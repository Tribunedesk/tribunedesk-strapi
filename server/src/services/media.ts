// Level 4 (media library): built in the next stage.
const todo = async (..._args: unknown[]): Promise<unknown> => {
  throw new Error('Level 4 is not built yet.');
};
export const syncCycle = todo;
export const inspect = todo;
export const addFile = todo;
export const editField = todo;
export const deleteFile = todo;
export const reset = todo;
export const registerMediaHooks = (_strapi: unknown) => undefined;
export const listHeld = todo;
export const decideHeld = todo;
export const resyncState = todo;
export const startResync = todo;
export const confirmResync = todo;
