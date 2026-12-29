import { emailHtml as layout } from "@/lib/email-layout";
import type { Email } from "@/lib/mailer";

const APP_NAME = "Plant Perfect Fargo's manual";

export function loginEmail(input: { to: string; name: string; url: string }): Email {
  const footer =
    "This link works once and expires in 15 minutes. If you did not ask for it, you can ignore this email.";
  return {
    to: input.to,
    subject: `Your sign-in link for ${APP_NAME}`,
    text: `Hi ${input.name},\n\nUse this link to sign in to ${APP_NAME}:\n\n${input.url}\n\n${footer}\n`,
    html: layout(
      [`Hi ${input.name},`, `Use the button below to sign in to ${APP_NAME}.`],
      "Sign in",
      input.url,
      footer,
    ),
  };
}

export function inviteEmail(input: {
  to: string;
  name: string;
  invitedBy: string;
  url: string;
}): Email {
  const footer =
    "This link works once and expires in 7 days. After that, go to the sign-in page and enter this email address to get a new link. There is no password.";
  return {
    to: input.to,
    subject: `You've been invited to ${APP_NAME}`,
    text: `Hi ${input.name},\n\n${input.invitedBy} invited you to ${APP_NAME}.\n\nUse this link to sign in:\n\n${input.url}\n\n${footer}\n`,
    html: layout(
      [`Hi ${input.name},`, `${input.invitedBy} invited you to ${APP_NAME}.`],
      "Open the manual",
      input.url,
      footer,
    ),
  };
}
