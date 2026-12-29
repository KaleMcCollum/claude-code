"use client";

import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import { closeHistory } from "@tiptap/pm/history";
import type { Node as TextNode } from "@tiptap/pm/model";
import { EditorState, NodeSelection, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { type Editor, EditorContent, Extension, Node, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { useEffect, useRef, useState, useTransition } from "react";
import { uploadFile } from "@/components/records/upload";
import type { ActionResult } from "@/lib/actions";
import { clearDraft, readDraft, writeDraft } from "@/lib/drafts";
import {
  PICTURE_ALT,
  PICTURE_INPUT_ACCEPT,
  PICTURE_INPUT_TYPES,
  documentFilePath,
  documentIdOfFileAddress,
  notAPictureForText,
} from "@/lib/record-fields";
import { PICTURE_TYPE, type RichDoc, isEmptyDoc, pictureIdOf, withoutPictures } from "@/lib/richtext";

/**
 * The one text editor used everywhere text is entered.
 * Formatting on offer matches what the server accepts (src/lib/richtext.ts):
 * bold, italic, underline, two heading sizes, bulleted and numbered lists,
 * checkboxes, links and tables.
 *
 * It has two looks. The full one (official text) shows the formatting
 * buttons all the time. The compact one (notes and comments) is a small text
 * area that grows as you type, with Save right under it and the same
 * formatting buttons behind one "Formatting" button. Inside a larger form
 * (the notes of an operations record) the compact one has no Save of its
 * own, and its "Formatting" button sits alone under the text.
 */

/** Editors whose text is on its way to the server right now. */
const savingEditors = new WeakSet<object>();

/**
 * When notes are written one after another, the box is emptied as soon as a
 * note is saved. Anything typed during that short moment would vanish with
 * it, so typing is held back until the save has finished.
 */
const HoldWhileSaving = Extension.create({
  name: "holdWhileSaving",
  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new Plugin({
        filterTransaction: (transaction) => !(transaction.docChanged && savingEditors.has(editor)),
      }),
    ];
  },
});

/**
 * A picture inside the text (Phase 4, slice 5): a block on a line of its
 * own that names a document of the library by its id and holds nothing
 * else. It is drawn from the app's one file address. No address is ever
 * part of the text: not for a moment while a picture is being sent, and
 * not from a paste.
 *
 * It reads itself back only from a picture that names a document: one
 * copied from a text of the app (`data-document-id`, which the editor and
 * `<RichText>` both write), or one copied with the browser's own "Copy
 * image", whose address is exactly the app's own address of a document's
 * file. The same document is then named a second time; nothing is sent.
 * Every other pasted picture is dropped, and the words around it are kept.
 */
function documentOfPastedPicture(element: HTMLElement): string | null {
  const named = pictureIdOf({ type: PICTURE_TYPE, attrs: { documentId: element.getAttribute("data-document-id") } });
  if (named) return named;
  const address = element.getAttribute("src");
  return address ? documentIdOfFileAddress(address, window.location.origin) : null;
}

const Picture = Node.create({
  name: PICTURE_TYPE,
  group: "block",
  atom: true,
  selectable: true,
  draggable: false,
  addAttributes() {
    return {
      documentId: {
        default: null,
        parseHTML: (element) => documentOfPastedPicture(element),
        // (Written by `renderHTML` below, with the address that goes with it.)
        renderHTML: () => ({}),
      },
    };
  },
  parseHTML() {
    return [{ tag: "img", getAttrs: (element) => (documentOfPastedPicture(element) ? null : false) }];
  },
  renderHTML({ node }) {
    const id = String(node.attrs.documentId ?? "");
    return ["img", { class: "rt-picture-img", "data-document-id": id, src: documentFilePath(id), alt: PICTURE_ALT, draggable: "false" }];
  },
  // A picture that has just come into the text (added, pasted, dropped) is
  // never left selected: the next key pressed would type over it. The
  // cursor goes to the line under it, and a picture with no line of text
  // under it gets an empty one. A picture is selected only by a tap or a
  // click on it (and by Undo, which puts things back as they were).
  addProseMirrorPlugins() {
    return [
      new Plugin({
        appendTransaction: (transactions, _before, state) => {
          if (!transactions.some((transaction) => transaction.docChanged && transaction.getMeta("history$") === undefined)) return null;
          const { selection } = state;
          if (!(selection instanceof NodeSelection) || selection.node.type.name !== PICTURE_TYPE) return null;
          const under = state.tr;
          if (!state.doc.resolve(selection.to).nodeAfter?.isTextblock) under.insert(selection.to, state.schema.nodes.paragraph.create());
          return under.setSelection(TextSelection.create(under.doc, selection.to + 1));
        },
      }),
    ];
  },
});

/**
 * Where a picture is on its way to: a line reading "Sending picture…"
 * that stands at its place and moves with the text while the person goes
 * on typing. It is drawn over the text, never part of it: it is not in
 * what is saved and not in the copy kept on the device. When its place is
 * deleted (or the whole text replaced) it goes with it, and the picture is
 * then not put in.
 */
type SendingChange = { add: { id: number; pos: number } } | { remove: number };
const sendingKey = new PluginKey<DecorationSet>("sendingPicture");
const SendingPicture = Extension.create({
  name: "sendingPicture",
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: sendingKey,
        state: {
          init: () => DecorationSet.empty,
          apply(transaction, current) {
            let set = current.map(transaction.mapping, transaction.doc);
            const change = transaction.getMeta(sendingKey) as SendingChange | undefined;
            if (change && "add" in change) {
              const line = document.createElement("div");
              line.className = "rt-sending";
              line.setAttribute("role", "status");
              line.textContent = "Sending picture\u2026";
              set = set.add(transaction.doc, [Decoration.widget(change.add.pos, line, { id: change.add.id, side: -1 })]);
            } else if (change) {
              set = set.remove(set.find(undefined, undefined, (spec) => spec.id === change.remove));
            }
            return set;
          },
        },
        props: {
          decorations(state) {
            return sendingKey.getState(state);
          },
        },
      }),
    ];
  },
});

/** Where the line of a picture that is being sent stands right now; null when it is gone. */
function sendingPlace(editor: Editor, id: number): number | null {
  const [found] = sendingKey.getState(editor.state)?.find(undefined, undefined, (spec) => spec.id === id) ?? [];
  return found ? found.from : null;
}

/**
 * Where a new picture goes, as a block of its own: above the line the
 * cursor is in when that line is empty (the empty line stays under it, to
 * go on typing), otherwise under the block the cursor is in. In a list
 * item, whose first block has to be a paragraph, it goes under. `at`: a
 * place in the text (where a file was dropped), instead of the cursor.
 */
function placeForPicture(doc: TextNode, at: number): number {
  const type = doc.type.schema.nodes[PICTURE_TYPE];
  const fits = (pos: number) => {
    const $pos = doc.resolve(pos);
    return $pos.parent.canReplaceWith($pos.index(), $pos.index(), type);
  };
  const $at = doc.resolve(Math.min(Math.max(at, 0), doc.content.size));
  if ($at.depth > 0 && $at.parent.isTextblock) {
    const before = $at.before();
    const after = $at.after();
    if ($at.parent.content.size === 0 && fits(before)) return before;
    if (fits(after)) return after;
  } else if (fits($at.pos)) {
    return $at.pos;
  }
  return doc.content.size;
}

/** True when what was pasted or dropped holds words (as text or as a page's markup). */
function holdsText(data: DataTransfer): boolean {
  return data.types.includes("text/html") || data.types.includes("text/plain");
}

const STILL_SENDING = "A picture is still being sent. Wait a moment, then save.";
/** The way out when a picture is slow or stuck: the button drawn with the sentence above. */
const LEAVE_OUT = "Leave the picture out";
const ONE_AT_A_TIME = "Add pictures one at a time.";
/** For a picture pasted or dropped in the short moment a text is on its way to be saved. (True afterwards too.) */
const NOT_WHILE_SAVING = "That picture was not added, because your text was being saved at that moment. Add it again.";

const baseExtensions = [
  StarterKit.configure({
    blockquote: false,
    code: false,
    codeBlock: false,
    horizontalRule: false,
    strike: false,
    heading: { levels: [2, 3] },
    link: {
      openOnClick: false,
      autolink: true,
      defaultProtocol: "https",
      protocols: ["http", "https", "mailto", "tel"],
    },
  }),
  TaskList,
  TaskItem.configure({ nested: true }),
  TableKit.configure({ table: { resizable: false } }),
  HoldWhileSaving,
];

/**
 * What the editor accepts, one fixed list per place (never built while
 * drawing): no pictures (the notes of a record), pictures that are there
 * already (`keep`), and pictures that can be added (`add`).
 * (Handed out for the unit tests, which read a text through each list.)
 */
export const EXTENSIONS = {
  none: baseExtensions,
  keep: [...baseExtensions, Picture],
  add: [...baseExtensions, Picture, SendingPicture],
};

/**
 * How a surrounding form reads the text when the editor sits inside it
 * without buttons of its own (the proposal form).
 */
export type EditorControl = {
  /** The text as it is right now. (Anything typed a moment ago is put in the safety copy first.) */
  getDoc: () => RichDoc;
  /**
   * What the text was typed against (see `baseId`): the one the editor
   * started from, or the one a picked-up copy was typed against. Null when
   * there was no saved text, or when the editor is not told (`baseId` left out).
   */
  getBase: () => string | null;
  /**
   * A choice the person has to make before the text can be sent (an
   * out-of-date copy was picked up), in words for them. Null when there is none.
   */
  problem: () => string | null;
  /** Call once the form has been saved: the safety copy is no longer needed. */
  saved: () => void;
  /**
   * Put this text in the box in place of what is there, as if the person
   * had typed it (Phase 5: a wording suggestion they chose to use, or their
   * own words put back). It goes into the safety copy like any typing, and
   * one press of the editor's Undo brings the earlier text back.
   */
  setDoc: (doc: RichDoc) => void;
};

type Shared = {
  initialDoc: RichDoc;
  /** Where the unsaved copy is kept on this device while typing. */
  draftKey: string;
  label: string;
  /** The small look for notes and comments. */
  compact?: boolean;
  /**
   * Put the cursor in the text and bring the editor into view. 0 (or left
   * out) does nothing; each new number does it again.
   */
  focusRequest?: number;
  /**
   * An id that changes whenever the saved text the editor starts from
   * (`initialDoc`) changes: for official text, the official version. Null:
   * there is no saved text yet. Left out: not used (notes and comments).
   *
   * The editor remembers the one it started from and keeps it in the copy on
   * the device. A copy picked up later that was typed against something
   * else is out of date: the person is told, shown `currentText`, and has to
   * choose before they can save.
   */
  baseId?: string | null;
  /** The saved text as it is now, drawn for reading, shown next to an out-of-date copy. */
  currentText?: React.ReactNode;
  /**
   * What the saved text is called, where it is not the official text (a
   * proposal being changed): `name` in the out-of-date notice ("before this
   * proposal was last changed"), `heading` above `currentText`.
   */
  baseWords?: { name: string; heading: string };
  /**
   * Pictures inside the text. Left out: the place takes none (a pasted
   * picture is dropped, the words are kept). `"add"`: the person may put
   * pictures in ("Picture" among the formatting buttons, a pasted or
   * dropped picture file). `"keep"`: pictures already in the text stay and
   * can be taken out, none can be added; for someone who may not manage
   * records, in an editor that opens on stored text. The page decides.
   */
  pictures?: "add" | "keep";
};

/** The usual way: the editor has its own Save and Cancel buttons. */
type WithButtons = Shared & {
  saveLabel: string;
  /** Shown next to the Save button, e.g. what saving will record. */
  note?: string;
  /**
   * `base` is what the text was typed against (see `baseId`; null when that
   * is not used). Send this one to the server, never the page's own value.
   */
  onSave: (doc: RichDoc, base: string | null) => Promise<ActionResult<unknown>>;
  /** Called when the editor should close: after a save, or after Cancel. */
  onDone: () => void;
  /**
   * For writing one note after another: when given, a successful save empties
   * the text, keeps the editor open with the cursor in it, and calls this
   * instead of `onDone`.
   */
  onSaved?: () => void;
  onReady?: undefined;
  onChosen?: undefined;
};

/**
 * Inside a larger form that has one button of its own: no Save or Cancel
 * here. The form is handed an `EditorControl` to read the text when its
 * button is pressed (and null when the editor goes away).
 */
type InsideForm = Shared & {
  onReady: (control: EditorControl | null) => void;
  /**
   * Called when the person has chosen what to do with text typed against
   * something older (start over, or keep what they typed), or has left out
   * a picture that was still being sent. The form takes its own message
   * about that away then.
   */
  onChosen?: () => void;
  saveLabel?: undefined;
  note?: undefined;
  onSave?: undefined;
  onDone?: undefined;
  onSaved?: undefined;
};

type Props = WithButtons | InsideForm;

function normalizeLink(input: string): string {
  const value = input.trim();
  if (!value) return "";
  if (/^(https?:\/\/|mailto:|tel:)/i.test(value)) return value;
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return `mailto:${value}`;
  return `https://${value}`;
}

/**
 * The editor's document as plain data, ready to be sent to the app.
 *
 * The editor hands out the settings of a block or of a link (a link's
 * address, whether a checkbox is ticked, the size of a heading, where a
 * numbered list starts) as objects of a special kind. Those are silently left
 * out when a document is sent to the app as it is: the link would be saved
 * as plain words, the checkbox unticked, a small heading as a large one.
 * Copying the document through text turns them into ordinary data.
 */
function docOf(editor: { getJSON: () => unknown }): RichDoc {
  return JSON.parse(JSON.stringify(editor.getJSON())) as RichDoc;
}

/**
 * Keep the unsaved text on this device (or drop the copy when there is
 * nothing to keep). `base` is what it was typed against.
 */
function keepCopy(draftKey: string, doc: RichDoc, dropIfEmpty: boolean, base: string | null | undefined): void {
  if (dropIfEmpty && isEmptyDoc(doc)) clearDraft(draftKey);
  else writeDraft(draftKey, doc, base);
}

const OFFICIAL_TEXT_WORDS = { name: "the official text", heading: "The official text now" };

/**
 * Said when Save is pressed while an out-of-date copy is waiting for a
 * choice. It says where the two choices are: in the notice above the text,
 * which on a phone can be more than a screen above the button.
 */
const CHOOSE_FIRST = "Choose first, above your text: start over from the current text, or keep what you typed.";

const timeFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

export default function RichTextEditor({
  initialDoc,
  draftKey,
  label,
  saveLabel,
  note,
  onSave,
  onDone,
  compact = false,
  onSaved,
  focusRequest = 0,
  onReady,
  onChosen,
  baseId,
  currentText,
  baseWords = OFFICIAL_TEXT_WORDS,
  pictures,
}: Props) {
  // Inside a form: the form has the button, this is only the text.
  const insideForm = onReady !== undefined;
  // This component only ever runs in the browser (it is loaded on demand).
  const [draft] = useState(() => readDraft(draftKey));
  // What the editor opens on. An editor that takes no pictures cannot read a
  // copy that holds one at all (it would open empty, words and all): the
  // picture is taken out of what it is handed, the words stay.
  const [startDoc] = useState<RichDoc>(() => {
    if (!draft) return initialDoc;
    return pictures === undefined ? (withoutPictures(draft.doc) ?? initialDoc) : draft.doc;
  });
  const [openedAt] = useState(() => Date.now());
  const [restoredAt, setRestoredAt] = useState<number | null>(draft?.at ?? null);
  const [changed, setChanged] = useState(draft !== null);
  // What the text in the editor was typed against. Set once, when the editor
  // opens: a picked-up copy brings its own (none at all for a copy from
  // before this was recorded), otherwise it is the saved text on the page.
  // It only changes when the person chooses to start over or to keep going.
  const [base, setBaseState] = useState<string | null | undefined>(() =>
    baseId === undefined ? undefined : draft ? draft.base : baseId,
  );
  // The same value for the timers and handlers below, which outlive a render.
  const baseRef = useRef(base);
  const setBase = (next: string | null | undefined) => {
    baseRef.current = next;
    setBaseState(next);
  };
  // The text here was typed against something other than what is saved now.
  const outOfDate = baseId !== undefined && base !== baseId;
  const [error, setError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkValue, setLinkValue] = useState("");
  // Compact look only: whether the formatting buttons are showing.
  const [toolsOpen, setToolsOpen] = useState(false);
  const [saving, startSaving] = useTransition();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saveRef = useRef<() => void>(() => {});
  const rootRef = useRef<HTMLDivElement>(null);
  // A new note or comment starts from nothing: there is no saved text to go
  // back to, and an empty box is not worth keeping a safety copy of.
  const startsEmpty = compact && isEmptyDoc(initialDoc);
  // The picture that is on its way (its number), read by Save, by the form's
  // button and by "Picture" at the moment of the press. Null: none.
  const sendingRef = useRef<number | null>(null);
  const sendingCount = useRef(0);
  const [sending, setSending] = useState(false);
  // What stops the bytes of the picture that is on its way.
  const stopSending = useRef<AbortController | null>(null);
  // Save was refused for a picture on its way: the way out is offered until that picture is settled.
  const [leaveOutOffered, setLeaveOutOffered] = useState(false);
  // Why a picture did not arrive. Kept apart from `error`, which the next
  // key pressed clears: this answer comes by itself while the person types.
  // It goes when the next picture is started, on Start over and after a save.
  const [pictureError, setPictureError] = useState<string | null>(null);
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const leaveOutRef = useRef<() => void>(() => {});
  const fileInput = useRef<HTMLInputElement>(null);
  const addPictureRef = useRef<(files: File[], at?: number) => void>(() => {});
  // One file that was pasted or dropped, with no words beside it.
  const filesAlone = (data: DataTransfer | null): File[] => (data && data.files.length > 0 && !holdsText(data) ? [...data.files] : []);

  const editor = useEditor({
    extensions: EXTENSIONS[pictures ?? "none"],
    // Never turn typed or pasted characters into formatting. Without this the
    // editor would, for example, swallow the asterisks in "12 * 4 * 2" and make
    // the 4 italic. Words must be stored exactly as typed; formatting comes
    // only from the toolbar and its keyboard shortcuts.
    enableInputRules: false,
    enablePasteRules: false,
    content: startDoc,
    // Safe because this component never renders on the server (it is loaded
    // on demand, in the browser only).
    immediatelyRender: true,
    editorProps: {
      attributes: { role: "textbox", "aria-multiline": "true", "aria-label": label },
      handleKeyDown: (_view, event) => {
        if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
          event.preventDefault();
          if (insideForm) rootRef.current?.closest("form")?.requestSubmit();
          else saveRef.current();
          return true;
        }
        return false;
      },
      // A picture file pasted with no words beside it (a screenshot) goes
      // the way a chosen file goes. A paste that holds words is left to the
      // editor exactly as before, whatever file comes with it: text copied
      // from Word or Excel arrives with a picture of itself, and the words
      // are what was meant.
      handlePaste: (_view, event) => {
        const files = pictures === "add" ? filesAlone(event.clipboardData) : [];
        if (files.length === 0) return false;
        event.preventDefault();
        addPictureRef.current(files);
        return true;
      },
      // A file dropped onto the text never makes the browser leave the page
      // (and lose what was typed). Where pictures can be added it is sent.
      // Something dragged inside the editor is the editor's own business.
      handleDrop: (view: EditorView, event, _slice, moved) => {
        if (moved || view.dragging) return false;
        const files = filesAlone(event.dataTransfer);
        if (files.length === 0) return false;
        event.preventDefault();
        if (pictures === "add") {
          addPictureRef.current(files, view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos);
        }
        return true;
      },
    },
    onUpdate: ({ editor: current }) => {
      setChanged(true);
      setError(null);
      // The place of a picture on its way was deleted: that picture is given up.
      if (sendingRef.current !== null && sendingPlace(current, sendingRef.current) === null) leaveOutRef.current();
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        timer.current = null;
        keepCopy(draftKey, docOf(current), startsEmpty, baseRef.current);
      }, 400);
    },
  });

  // Keep the safety copy current if the page is hidden or closed mid-typing.
  useEffect(() => {
    if (!editor) return;
    const flush = () => {
      if (!timer.current) return;
      clearTimeout(timer.current);
      timer.current = null;
      keepCopy(draftKey, docOf(editor), startsEmpty, baseRef.current);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pagehide", flush);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pagehide", flush);
    };
  }, [editor, draftKey, startsEmpty]);

  // Put the cursor in the text when asked (a new note, a comment), and make
  // sure the whole box, Save button included, is on screen.
  useEffect(() => {
    // (An editor made while the page was still loading can already have been
    // thrown away; its replacement arrives a moment later and runs this again.)
    if (!editor || editor.isDestroyed || !focusRequest) return;
    editor.commands.focus("end");
    rootRef.current?.scrollIntoView({ block: "nearest" });
  }, [editor, focusRequest]);

  const active = useEditorState({
    editor,
    selector: ({ editor: e }) =>
      e
        ? {
            bold: e.isActive("bold"),
            italic: e.isActive("italic"),
            underline: e.isActive("underline"),
            block: e.isActive("heading", { level: 2 })
              ? "h2"
              : e.isActive("heading", { level: 3 })
                ? "h3"
                : "p",
            bullets: e.isActive("bulletList"),
            numbers: e.isActive("orderedList"),
            checks: e.isActive("taskList"),
            link: e.isActive("link"),
            table: e.isActive("table"),
            picture: pictures !== undefined && e.isActive(PICTURE_TYPE),
            canUndo: e.can().undo(),
            canRedo: e.can().redo(),
          }
        : null,
  });

  const stopTimer = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };

  // Inside a form, hand the form a way to read the text and to say "saved".
  useEffect(() => {
    if (!onReady || !editor) return;
    onReady({
      getDoc: () => {
        // Words typed a moment ago go into the safety copy now. Nothing else
        // is written: text nobody touched is not worth a copy, and a copy of
        // it would later be taken for the person's own changes.
        if (timer.current) {
          clearTimeout(timer.current);
          timer.current = null;
          keepCopy(draftKey, docOf(editor), startsEmpty, baseRef.current);
        }
        return docOf(editor);
      },
      getBase: () => baseRef.current ?? null,
      // (Asked at the moment of the form's press: the picture on its way is read then.)
      problem: () => {
        if (sendingRef.current !== null && sendingPlace(editor, sendingRef.current) !== null) {
          setLeaveOutOffered(true);
          return STILL_SENDING;
        }
        return outOfDate ? CHOOSE_FIRST : null;
      },
      saved: () => {
        if (timer.current) clearTimeout(timer.current);
        timer.current = null;
        clearDraft(draftKey);
      },
      setDoc: (doc) => {
        editor.commands.setContent(doc, { emitUpdate: true });
      },
    });
    return () => onReady(null);
  }, [onReady, editor, draftKey, startsEmpty, outOfDate]);

  const save = () => {
    if (!editor || saving || !onSave) return;
    // Nothing is saved without a picture that is still on its way, and it
    // does not land in the next note either. (Only while its line still
    // stands in the text: a picture whose place is gone will not be put in.)
    if (sendingRef.current !== null && sendingPlace(editor, sendingRef.current) !== null) {
      setError(STILL_SENDING);
      setLeaveOutOffered(true);
      return;
    }
    if (outOfDate) {
      setError(CHOOSE_FIRST);
      return;
    }
    const doc = docOf(editor);
    // As in getDoc above: only what was typed a moment ago is written.
    if (timer.current) {
      stopTimer();
      keepCopy(draftKey, doc, startsEmpty, baseRef.current);
    }
    startSaving(async () => {
      if (onSaved) savingEditors.add(editor);
      let result: ActionResult<unknown>;
      try {
        result = await onSave(doc, baseRef.current ?? null);
      } catch {
        // The request never reached the app (for example a phone with no
        // signal). The text is still here and in the safety copy.
        result = {
          ok: false,
          error: "That did not go through. Check your connection and try again. Your text is still here.",
        };
      } finally {
        savingEditors.delete(editor);
      }
      if (!result.ok) {
        setError(result.error);
        return;
      }
      clearDraft(draftKey);
      setPictureError((now) => (now === NOT_WHILE_SAVING ? now : null));
      if (!onSaved) {
        onDone?.();
        return;
      }
      // Ready for the next one: a brand-new empty text (so Undo cannot bring
      // the saved words back into the box), with the cursor still in it.
      if (!editor.isDestroyed) {
        editor.view.updateState(
          EditorState.create({ schema: editor.schema, plugins: editor.state.plugins }),
        );
        // An empty step, so the formatting buttons catch up with the new text.
        editor.view.dispatch(editor.state.tr);
        editor.commands.focus();
      }
      setRestoredAt(null);
      setChanged(false);
      setConfirmDiscard(false);
      onSaved();
    });
  };
  useEffect(() => {
    saveRef.current = save;
  });

  const discard = () => {
    stopTimer();
    clearDraft(draftKey);
    onDone?.();
  };

  /**
   * Give up the picture that is on its way: its line goes, its bytes stop
   * travelling, and Save is free again. (Whatever of it has arrived is a
   * document nobody uses.) Does nothing when no picture is on its way.
   */
  const leavePictureOut = () => {
    const id = sendingRef.current;
    if (id === null) return;
    sendingRef.current = null;
    stopSending.current?.abort();
    stopSending.current = null;
    setSending(false);
    setLeaveOutOffered(false);
    setError((now) => (now === STILL_SENDING ? null : now));
    if (editor && !editor.isDestroyed && sendingPlace(editor, id) !== null) editor.view.dispatch(editor.state.tr.setMeta(sendingKey, { remove: id }));
  };
  useEffect(() => {
    leaveOutRef.current = leavePictureOut;
  });

  /** Drop what was typed and begin again from the saved text as it is now. */
  const startOver = () => {
    if (!editor) return;
    stopTimer();
    // A picture on its way was chosen for the text that is thrown away here: it is not put in.
    leavePictureOut();
    setPictureError(null);
    editor.commands.setContent(initialDoc, { emitUpdate: false });
    clearDraft(draftKey);
    setRestoredAt(null);
    setChanged(false);
    setError(null);
    if (baseId !== undefined) setBase(baseId);
    onChosen?.();
  };

  /**
   * An out-of-date copy: go on with what was typed, knowing the saved text
   * has changed. From here on it counts as typed against the saved text as
   * it is now, and the copy on the device says so too.
   */
  const keepTyped = () => {
    if (!editor || baseId === undefined) return;
    stopTimer();
    setBase(baseId);
    setError(null);
    keepCopy(draftKey, docOf(editor), startsEmpty, baseId);
    onChosen?.();
  };

  /**
   * Send one picture file and put it into the text. Nothing is put in until
   * the app has answered with the document it wrote down: until then only
   * a line that is not part of the text stands at its place. It goes in
   * only if that line is still there (the place was not deleted, the text
   * not started over, the editor not closed); otherwise the picture is
   * simply a document nobody uses yet.
   */
  const addPicture = async (files: File[], at?: number) => {
    if (!editor || editor.isDestroyed || pictures !== "add") return;
    const [file, ...rest] = files;
    if (!file) return;
    // A picture pasted or dropped while another is on its way, or while the
    // text is being saved, is not taken: said in a sentence, never swallowed.
    if (sendingRef.current !== null) {
      setError(ONE_AT_A_TIME);
      return;
    }
    if (saving) {
      setPictureError(NOT_WHILE_SAVING);
      return;
    }
    setPictureError(null);
    // Said before a byte is sent, where the browser knows what the file is. (The app decides from the file itself.)
    if (file.type !== "" && !PICTURE_INPUT_TYPES.includes(file.type)) {
      setError(notAPictureForText(file.name));
      return;
    }
    const id = (sendingCount.current += 1);
    const pos = placeForPicture(editor.state.doc, at ?? editor.state.selection.from);
    editor.view.dispatch(editor.state.tr.setMeta(sendingKey, { add: { id, pos } }));
    sendingRef.current = id;
    setSending(true);
    // (Said again once the picture is in: a change to the text clears the line.)
    const oneAtATime = rest.length > 0 ? ONE_AT_A_TIME : null;
    setError(oneAtATime);
    const stop = new AbortController();
    stopSending.current = stop;
    const result = await uploadFile(file, undefined, { forText: true, signal: stop.signal });
    // Given up meanwhile (left out, started over): nothing more to do, and
    // a later picture's line is not this answer's to clear.
    if (sendingRef.current !== id) return;
    sendingRef.current = null;
    stopSending.current = null;
    setSending(false);
    setLeaveOutOffered(false);
    setError((now) => (now === STILL_SENDING ? null : now));
    if (editor.isDestroyed) return;
    const place = sendingPlace(editor, id);
    if (place === null) return;
    const done = editor.state.tr.setMeta(sendingKey, { remove: id });
    if (!result.ok) {
      editor.view.dispatch(done);
      // (Not `error`: the person may be typing, and the next key would take the reason away.)
      setPictureError(result.error);
      return;
    }
    // One step of its own, so Undo takes the picture out again in one, and
    // takes nothing typed just before it out with it.
    closeHistory(done);
    done.insert(place, editor.schema.nodes[PICTURE_TYPE].create({ documentId: result.id }));
    // The cursor goes to the line under the picture, never onto the picture
    // itself: the next key pressed would type over it. A picture at the very
    // end gets an empty line under it for that.
    const after = done.doc.resolve(place + 1);
    if (!after.nodeAfter?.isTextblock) done.insert(after.pos, editor.schema.nodes.paragraph.create());
    done.setSelection(TextSelection.create(done.doc, place + 2));
    editor.view.dispatch(done.scrollIntoView());
    if (oneAtATime) setError(oneAtATime);
  };
  useEffect(() => {
    addPictureRef.current = (files, at) => void addPicture(files, at);
  });
  // The reason a picture did not arrive may be under a long text: bring it into view.
  useEffect(() => {
    if (pictureError) noticeRef.current?.scrollIntoView({ block: "nearest" });
  }, [pictureError]);

  /** "Picture": open the phone's or computer's own chooser. */
  const choosePicture = () => {
    if (!editor || sendingRef.current !== null) return;
    // A phone may throw the page away while its camera is open: what was
    // typed a moment ago goes into the copy on the device first. Text nobody
    // touched gets no copy (it would later be taken for the person's own changes).
    if (timer.current) {
      stopTimer();
      keepCopy(draftKey, docOf(editor), startsEmpty, baseRef.current);
    }
    fileInput.current?.click();
  };

  const openLink = () => {
    if (!editor) return;
    setLinkValue((editor.getAttributes("link").href as string | undefined) ?? "");
    setLinkOpen(true);
  };

  const applyLink = () => {
    if (!editor) return;
    const href = normalizeLink(linkValue);
    const chain = editor.chain().focus().extendMarkRange("link");
    if (!href) {
      chain.unsetLink().run();
    } else if (editor.state.selection.empty && !editor.isActive("link")) {
      chain
        .insertContent({ type: "text", text: linkValue.trim(), marks: [{ type: "link", attrs: { href } }] })
        .run();
    } else {
      chain.setLink({ href }).run();
    }
    setLinkOpen(false);
  };

  if (!editor || !active) return <p className="muted">Preparing the editor</p>;

  // Pressing a button must not take the cursor (and a phone's keyboard) away
  // from the text.
  const keepCursor = (event: React.MouseEvent) => event.preventDefault();
  const showTools = !compact || toolsOpen;

  const tool = (
    text: React.ReactNode,
    title: string,
    run: () => void,
    pressed?: boolean,
    disabled?: boolean,
  ) => (
    <button
      type="button"
      className="tool"
      title={title}
      aria-label={title}
      aria-pressed={pressed}
      disabled={disabled}
      onMouseDown={keepCursor}
      onClick={run}
    >
      {text}
    </button>
  );

  // Compact look only: the one button that shows and hides the formatting buttons.
  const toolsToggle = (
    <button
      type="button"
      className="btn-text editor-tools-toggle"
      aria-expanded={toolsOpen}
      onMouseDown={keepCursor}
      onClick={() => {
        setToolsOpen(!toolsOpen);
        setLinkOpen(false);
      }}
    >
      Formatting
    </button>
  );

  return (
    <div ref={rootRef} className={compact ? "editor-block compact" : "editor-block"}>
      {outOfDate ? (
        <>
          <div className="notice editor-outdated">
            <p>
              You typed this on {timeFormat.format(new Date(restoredAt ?? openedAt))}, before{" "}
              {baseWords.name} was last changed. It does not include that change.
            </p>
            <div className="row">
              <button type="button" className="btn-text" onClick={startOver}>
                Start over from the current text
              </button>
              <button type="button" className="btn-text" onClick={keepTyped}>
                Keep what I typed
              </button>
            </div>
          </div>
          {currentText && (
            <div className="editor-current">
              <h3>{baseWords.heading}</h3>
              {/* (Alone in its wrapper: it is handed over ready-made by the page.) */}
              <div>{currentText}</div>
            </div>
          )}
        </>
      ) : (
        restoredAt !== null &&
        (startsEmpty ? (
          <p className="muted small editor-restored">
            Picked up what you typed on {timeFormat.format(new Date(restoredAt))}. It was kept on
            this device.
          </p>
        ) : (
          <p className="notice">
            Picked up your unsaved changes from {timeFormat.format(new Date(restoredAt))}.{" "}
            <button type="button" className="btn-text" onClick={startOver}>
              Start over from the saved text
            </button>
          </p>
        ))
      )}
      <div className={compact ? "editor compact" : "editor"}>
        {(showTools || active.picture) && (
        // One piece that stays on screen while the text scrolls: the formatting
        // buttons and, under them, the row of a selected picture.
        <div className="editor-tools">
        {showTools && (
        <div className="toolbar" role="toolbar" aria-label="Formatting">
          <select
            className="tool"
            aria-label="Text size"
            value={active.block}
            onChange={(event) => {
              const value = event.target.value;
              const chain = editor.chain().focus();
              if (value === "p") chain.setParagraph().run();
              else chain.setHeading({ level: value === "h2" ? 2 : 3 }).run();
            }}
          >
            <option value="p">Normal text</option>
            <option value="h2">Heading</option>
            <option value="h3">Small heading</option>
          </select>
          <span className="sep" />
          {tool(<strong>B</strong>, "Bold", () => editor.chain().focus().toggleBold().run(), active.bold)}
          {tool(<em>I</em>, "Italic", () => editor.chain().focus().toggleItalic().run(), active.italic)}
          {tool(<u>U</u>, "Underline", () => editor.chain().focus().toggleUnderline().run(), active.underline)}
          <span className="sep" />
          {tool("Bullets", "Bulleted list", () => editor.chain().focus().toggleBulletList().run(), active.bullets)}
          {tool("Numbers", "Numbered list", () => editor.chain().focus().toggleOrderedList().run(), active.numbers)}
          {tool("Checkboxes", "Checkbox list", () => editor.chain().focus().toggleTaskList().run(), active.checks)}
          <span className="sep" />
          {tool("Link", "Add or change a link", openLink, active.link)}
          {tool(
            "Table",
            "Insert a table",
            () => editor.chain().focus().insertTable({ rows: 3, cols: 2, withHeaderRow: true }).run(),
            undefined,
            active.table,
          )}
          {pictures === "add" && (
            // (Written out, not through `tool`: its press reads what is being sent at that moment.)
            <button
              type="button"
              className="tool tool-picture"
              title="Add a picture"
              aria-label="Add a picture"
              disabled={saving || sending}
              onMouseDown={keepCursor}
              onClick={choosePicture}
            >
              Picture
            </button>
          )}
          <span className="tool-group-end">
            {tool("Undo", "Undo", () => editor.chain().focus().undo().run(), undefined, !active.canUndo)}
            {tool("Redo", "Redo", () => editor.chain().focus().redo().run(), undefined, !active.canRedo)}
          </span>
        </div>
        )}
        {active.picture && (
          // A phone shows no keyboard for a picture that is selected, so there is a button to take it out.
          <div className="toolbar-extra" role="toolbar" aria-label="Picture">
            <span className="muted">Picture:</span>
            {tool("Remove picture", "Take this picture out of the text", () => editor.chain().focus().deleteSelection().run())}
          </div>
        )}
        </div>
        )}

        {showTools && linkOpen && (
          <div className="toolbar-extra">
            <input
              className="input"
              type="url"
              inputMode="url"
              placeholder="Web address, for example plantperfect.com"
              aria-label="Link address"
              value={linkValue}
              autoFocus
              onChange={(event) => setLinkValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  applyLink();
                }
                if (event.key === "Escape") setLinkOpen(false);
              }}
            />
            <button type="button" className="btn" onClick={applyLink}>
              {linkValue.trim() ? "Apply link" : "Remove link"}
            </button>
            <button type="button" className="btn-text" onClick={() => setLinkOpen(false)}>
              Cancel
            </button>
          </div>
        )}

        {active.table && (
          <div className="toolbar-extra" role="toolbar" aria-label="Table">
            <span className="muted">Table:</span>
            {tool("Add row", "Add a row below", () => editor.chain().focus().addRowAfter().run())}
            {tool("Add column", "Add a column to the right", () => editor.chain().focus().addColumnAfter().run())}
            {tool("Remove row", "Remove this row", () => editor.chain().focus().deleteRow().run())}
            {tool("Remove column", "Remove this column", () => editor.chain().focus().deleteColumn().run())}
            {tool("Remove table", "Remove the whole table", () => editor.chain().focus().deleteTable().run())}
          </div>
        )}

        <EditorContent editor={editor} />
        {pictures === "add" && (
          // The second file input of the app (the other is in `useUploads`): one picture, for this text.
          <input
            ref={fileInput}
            type="file"
            hidden
            tabIndex={-1}
            aria-hidden="true"
            accept={PICTURE_INPUT_ACCEPT}
            onChange={(event) => {
              const files = [...(event.target.files ?? [])];
              // (Emptied, so that the same file can be chosen again.)
              event.target.value = "";
              void addPicture(files);
            }}
          />
        )}
      </div>

      {(error ?? pictureError) && (
        <p ref={noticeRef} className="notice error" role="alert" style={{ marginTop: 10 }}>
          {error ?? pictureError}
        </p>
      )}
      {sending && leaveOutOffered && (
        // The way out when a picture is slow or stuck. (Inside a form, the sentence that goes with it is at the form's button.)
        <p className="editor-leave-out">
          <button
            type="button"
            className="btn-text"
            onMouseDown={keepCursor}
            onClick={() => {
              leavePictureOut();
              onChosen?.();
            }}
          >
            {LEAVE_OUT}
          </button>
        </p>
      )}

      {insideForm ? (
        // The form has the buttons. The small look still needs its way to the
        // formatting buttons: it sits alone under the text.
        compact && <div className="editor-actions editor-in-form">{toolsToggle}</div>
      ) : confirmDiscard ? (
        <div className="editor-actions">
          <span>{startsEmpty ? "Throw away what you typed?" : "Throw away your changes?"}</span>
          <button type="button" className="btn btn-danger" onClick={discard}>
            {startsEmpty ? "Throw away" : "Discard changes"}
          </button>
          <button type="button" className="btn" onClick={() => setConfirmDiscard(false)}>
            {startsEmpty ? "Keep typing" : "Keep editing"}
          </button>
        </div>
      ) : (
        <div className="editor-actions">
          <button
            type="button"
            className="btn btn-primary"
            // In the compact look the cursor stays in the text, so the next
            // note can be typed straight away.
            onMouseDown={compact ? keepCursor : undefined}
            onClick={save}
            disabled={saving}
          >
            {saving ? "Saving" : saveLabel}
          </button>
          <button
            type="button"
            className="btn"
            disabled={saving}
            onClick={() => {
              const nothingTyped = startsEmpty && isEmptyDoc(docOf(editor));
              if (changed && !nothingTyped) setConfirmDiscard(true);
              else discard();
            }}
          >
            Cancel
          </button>
          {compact && toolsToggle}
          {note && <span className="muted small">{note}</span>}
        </div>
      )}
    </div>
  );
}
