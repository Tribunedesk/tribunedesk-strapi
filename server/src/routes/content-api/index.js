"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.default = () => ({
    type: 'content-api',
    routes: [
        {
            method: 'POST',
            path: '/webhook',
            handler: 'webhook.receive',
            config: { auth: false, policies: [] },
        },
        {
            method: 'GET',
            path: '/read-more/:documentId',
            handler: 'webhook.readMore',
            config: { auth: false, policies: [] },
        },
    ],
});
