"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isInternal = exports.internal = exports.st = void 0;
const node_async_hooks_1 = require("node:async_hooks");
// Strapi sets a global `strapi` once it has loaded; every service reads it from here.
const st = () => globalThis.strapi;
exports.st = st;
// Marks work the plugin does itself (a delivery, applying the media feed), so the hooks
// that watch editors' changes leave it alone.
exports.internal = new node_async_hooks_1.AsyncLocalStorage();
const isInternal = (reason) => {
    const ctx = exports.internal.getStore();
    return Boolean(ctx && (!reason || ctx.reason === reason));
};
exports.isInternal = isInternal;
