/**
 * What the method groups of `keepplain serve` share (serve.mjs, serve-index.mjs): the error a request is answered with,
 * and the way a decision taken through the app is written down.
 */

/** The way a decision taken in the app is written (memory_events.way, memories.confirmed_by, task_choices.way). */
export const WAY = 'app';

/** An error a request is answered with: {code, message, data?}. */
export class RpcError extends Error {
    constructor(code, message, data = undefined) {
        super(message);
        this.code = code;
        this.data = data;
    }
}
