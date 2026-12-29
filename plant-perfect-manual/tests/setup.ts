/**
 * Runs before every test file. No test may send a real email: the key of
 * the email service is taken out of the environment, whatever the shell
 * that started the tests had set. (Emails then land in a folder, or in the
 * `send` a test passes in.)
 */
delete process.env.RESEND_API_KEY;
