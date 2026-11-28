"use strict";
// The plugin's own tables. They are raw database models (like Strapi's core store), not
// content types: nobody edits them in the Content Manager, and they carry the unique
// indexes the lock and the upsert rely on (guide/1-article-delivery.md, "Store under a
// unique key").
Object.defineProperty(exports, "__esModule", { value: true });
exports.models = exports.UID = void 0;
exports.UID = {
    article: 'tribunedesk::article',
    lock: 'tribunedesk::lock',
    job: 'tribunedesk::job',
    log: 'tribunedesk::log',
    person: 'tribunedesk::person',
    readMore: 'tribunedesk::read-more',
    termChange: 'tribunedesk::term-change',
    media: 'tribunedesk::media',
    mediaEdit: 'tribunedesk::media-edit',
    mediaDeletion: 'tribunedesk::media-deletion',
};
const id = { type: 'increments' };
exports.models = [
    {
        uid: exports.UID.article,
        singularName: 'tribunedesk_article',
        tableName: 'tribunedesk_articles',
        attributes: {
            id,
            article_id: { type: 'string' },
            document_id: { type: 'string' },
            sent_at: { type: 'string' },
            delivery_id: { type: 'string' },
            scheduled_at: { type: 'datetime' },
            reported_url: { type: 'string' },
            reported_social: { type: 'boolean' },
            source_html: { type: 'text' },
            rendered_html: { type: 'text' },
            link_targets: { type: 'text' },
            state: { type: 'json' },
            updated_at: { type: 'datetime' },
        },
        indexes: [{ name: 'tribunedesk_articles_article_uq', columns: ['article_id'], type: 'unique' }],
    },
    {
        uid: exports.UID.lock,
        singularName: 'tribunedesk_lock',
        tableName: 'tribunedesk_locks',
        attributes: {
            id,
            lock_key: { type: 'string' },
            owner: { type: 'string' },
            expires_at: { type: 'biginteger' },
        },
        indexes: [{ name: 'tribunedesk_locks_key_uq', columns: ['lock_key'], type: 'unique' }],
    },
    {
        uid: exports.UID.job,
        singularName: 'tribunedesk_job',
        tableName: 'tribunedesk_jobs',
        attributes: {
            id,
            job_type: { type: 'string' },
            unique_key: { type: 'string' },
            payload: { type: 'json' },
            attempts: { type: 'integer' },
            run_at: { type: 'biginteger' },
            last_error: { type: 'text' },
        },
        indexes: [{ name: 'tribunedesk_jobs_unique_uq', columns: ['unique_key'], type: 'unique' }],
    },
    {
        uid: exports.UID.log,
        singularName: 'tribunedesk_log',
        tableName: 'tribunedesk_log',
        attributes: {
            id,
            channel: { type: 'string' },
            level: { type: 'string' },
            article_id: { type: 'string' },
            message: { type: 'text' },
            created_at: { type: 'datetime' },
        },
    },
    {
        uid: exports.UID.person,
        singularName: 'tribunedesk_person',
        tableName: 'tribunedesk_people',
        attributes: {
            id,
            td_id: { type: 'string' },
            name: { type: 'string' },
            email: { type: 'string' },
            last_seen: { type: 'datetime' },
        },
        indexes: [{ name: 'tribunedesk_people_td_uq', columns: ['td_id'], type: 'unique' }],
    },
    {
        uid: exports.UID.readMore,
        singularName: 'tribunedesk_read_more',
        tableName: 'tribunedesk_read_more',
        attributes: {
            id,
            source_article_id: { type: 'string' },
            target_article_id: { type: 'string' },
            distance: { type: 'float' },
        },
    },
    {
        uid: exports.UID.termChange,
        singularName: 'tribunedesk_term_change',
        tableName: 'tribunedesk_term_changes',
        attributes: {
            id,
            taxonomy: { type: 'string' },
            cms_term_id: { type: 'string' },
            name: { type: 'string' },
            slug: { type: 'string' },
            deleted: { type: 'boolean' },
            created_at: { type: 'datetime' },
        },
    },
    {
        uid: exports.UID.media,
        singularName: 'tribunedesk_media',
        tableName: 'tribunedesk_media',
        attributes: {
            id,
            file_id: { type: 'integer' },
            asset_id: { type: 'string' },
            source_url: { type: 'string' },
            sha256: { type: 'string' },
            from_td: { type: 'boolean' },
            send_state: { type: 'string' },
            send_reason: { type: 'string' },
            first_sent_at: { type: 'datetime' },
            versions: { type: 'json' },
            set_aside: { type: 'json' },
            deleted_in_td: { type: 'boolean' },
            created_at: { type: 'datetime' },
        },
        indexes: [{ name: 'tribunedesk_media_file_uq', columns: ['file_id'], type: 'unique' }],
    },
    {
        uid: exports.UID.mediaEdit,
        singularName: 'tribunedesk_media_edit',
        tableName: 'tribunedesk_media_edits',
        attributes: {
            id,
            file_id: { type: 'integer' },
            field: { type: 'string' },
            changed_at: { type: 'datetime' },
        },
        indexes: [
            { name: 'tribunedesk_media_edits_uq', columns: ['file_id', 'field'], type: 'unique' },
        ],
    },
    {
        uid: exports.UID.mediaDeletion,
        singularName: 'tribunedesk_media_deletion',
        tableName: 'tribunedesk_media_deletions',
        attributes: {
            id,
            cms_media_id: { type: 'string' },
            deleted_at: { type: 'datetime' },
        },
        indexes: [
            { name: 'tribunedesk_media_deletions_uq', columns: ['cms_media_id'], type: 'unique' },
        ],
    },
];
