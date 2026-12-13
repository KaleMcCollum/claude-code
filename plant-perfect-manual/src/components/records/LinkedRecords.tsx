import type { LinkedRecords as LinkedRecordsData } from "@/lib/home-blocks";
import { QuoteRow } from "./QuoteRow";
import { RecordList } from "./RecordList";
import { TodoRow } from "./TodoRow";

type Props = {
  /** What `loadLinkedRecords` handed back for this section (it answers null when nothing is linked). */
  linked: LinkedRecordsData;
  /** The person may manage records (an Owner): a to-do can be ticked done right here. */
  canManage: boolean;
  /** The US Central day (`centralDateKey()`). */
  today: string;
};

/**
 * On a manual section's page, between Official and Discussion: the records
 * that are linked to this section. Its to-dos that are not done, by due
 * date, and its quotes. Drawn only when something is linked (the page asks
 * `loadLinkedRecords`, which then answers), and like neither Official nor
 * Discussion: no box, no gray. The link is made on the to-do or the quote
 * itself ("Linked section" in its form).
 */
export function LinkedRecords({ linked, canManage, today }: Props) {
  return (
    <section className="block records-home" aria-labelledby="linked-heading">
      <div className="block-head">
        <h2 id="linked-heading">Linked records</h2>
      </div>
      {linked.todos.length > 0 && (
        <div className="linked-kind" role="group" aria-label="Linked to-dos">
          <h3 className="todo-group-name">To-dos ({linked.todos.length}{linked.moreTodos ? "+" : ""})</h3>
          <RecordList label="Linked to-dos">
            {linked.todos.map((todo) => (
              <TodoRow key={todo.id} todo={todo} today={today} canTick={canManage} hideSection />
            ))}
          </RecordList>
          {linked.moreTodos && <p className="muted small record-list-note">These are the first {linked.todos.length}. The rest are on the To-do page.</p>}
        </div>
      )}
      {linked.quotes.length > 0 && (
        <div className="linked-kind" role="group" aria-label="Linked quotes">
          <h3 className="todo-group-name">Quotes ({linked.quotes.length}{linked.moreQuotes ? "+" : ""})</h3>
          <RecordList label="Linked quotes">
            {linked.quotes.map((quote) => (
              <QuoteRow key={quote.id} quote={quote} today={today} />
            ))}
          </RecordList>
          {linked.moreQuotes && <p className="muted small record-list-note">These are the first {linked.quotes.length}. The rest are in the list of quotes.</p>}
        </div>
      )}
    </section>
  );
}
