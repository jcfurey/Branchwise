// What a page in a browser window and the program serving it agree on, besides the messages.

/** Trades the token in the address that opened the page for a key. */
export const SESSION_PATH = "/session";
/** Answers with the host's messages, one a line, for as long as the page is open. */
export const EVENTS_PATH = "/events";
/** Takes a list of the page's messages. */
export const MESSAGES_PATH = "/messages";

// Headers of their own: a page of another site could not send them without the program's leave.
export const SESSION_HEADER = "X-Branchwise-Session";
export const PAGE_HEADER = "X-Branchwise-Page";
