"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.TRUSTED_PLAYERS = void 0;
exports.isTrustedEmbed = isTrustedEmbed;
exports.sanitizeArticleHtml = sanitizeArticleHtml;
exports.imagesOf = imagesOf;
exports.plainText = plainText;
const sanitize_html_1 = __importDefault(require("sanitize-html"));
const htmlparser2_1 = require("htmlparser2");
// The players the WordPress plugin keeps (guide/1-article-delivery.md, "The HTML body",
// Embeds): YouTube, Vimeo, X, Instagram, TikTok and Facebook.
exports.TRUSTED_PLAYERS = [
    { host: 'www.youtube.com', path: '/embed/' },
    { host: 'www.youtube-nocookie.com', path: '/embed/' },
    { host: 'player.vimeo.com', path: '/video/' },
    { host: 'platform.twitter.com', path: '/embed/' },
    { host: 'www.instagram.com', path: '/p/' },
    { host: 'www.instagram.com', path: '/reel/' },
    { host: 'www.tiktok.com', path: '/embed/' },
    { host: 'www.facebook.com', path: '/plugins/' },
];
const DROP = 'td-dropped';
function isTrustedEmbed(src, players = exports.TRUSTED_PLAYERS) {
    if (!src)
        return false;
    let url;
    try {
        url = new URL(src.trim());
    }
    catch {
        return false;
    }
    if (url.protocol !== 'https:' || url.username || url.password)
        return false;
    if (url.port && url.port !== '443')
        return false;
    return players.some((p) => url.hostname === p.host && url.pathname.startsWith(p.path));
}
// The positions (in document order) of the iframes the parser reads with more than one
// `src`: the guide removes such an iframe, whatever its first address.
function iframesWithTwoSources(html) {
    const bad = new Set();
    let index = -1;
    let inIframe = false;
    let srcCount = 0;
    const parser = new htmlparser2_1.Parser({
        onopentagname(name) {
            inIframe = name === 'iframe';
            if (inIframe) {
                index += 1;
                srcCount = 0;
            }
        },
        onattribute(name) {
            if (inIframe && name === 'src') {
                srcCount += 1;
                if (srcCount > 1)
                    bad.add(index);
            }
        },
    }, { decodeEntities: true, lowerCaseAttributeNames: true, lowerCaseTags: true });
    parser.write(html);
    parser.end();
    return bad;
}
const UNWRAP = 'td-unwrap';
function sanitizeArticleHtml(html, options = {}) {
    const players = options.players || exports.TRUSTED_PLAYERS;
    const twoSources = iframesWithTwoSources(html);
    let iframeIndex = -1;
    return (0, sanitize_html_1.default)(html, {
        allowedTags: [
            'p', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'b', 'em', 'i', 'u', 'br', 'hr',
            'ul', 'ol', 'li', 'blockquote', 'a', 'figure', 'figcaption', 'img',
            'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col',
            'iframe',
        ],
        // Removed together with their content (guide: script, style, object, embed, form,
        // svg, math); any other tag off the list loses the tag and keeps its text.
        nonTextTags: ['script', 'style', 'object', 'embed', 'form', 'svg', 'math', 'textarea',
            'option', 'noscript', 'template', DROP],
        disallowedTagsMode: 'discard',
        allowedAttributes: {
            a: ['href', 'target', 'rel', 'title'],
            img: ['src', 'alt', 'width', 'height', 'data-td-*'],
            figure: ['class'],
            iframe: ['src', 'width', 'height', 'frameborder', 'allowfullscreen', 'allow', 'title'],
            th: ['colspan', 'rowspan', 'scope'],
            td: ['colspan', 'rowspan'],
            col: ['span'],
            colgroup: ['span'],
        },
        allowedSchemes: ['http', 'https', 'mailto'],
        allowedSchemesByTag: { iframe: ['https'] },
        allowedSchemesAppliedToAttributes: ['href', 'src'],
        allowProtocolRelative: false,
        allowVulnerableTags: false,
        transformTags: {
            iframe: (tagName, attribs) => {
                iframeIndex += 1;
                if (twoSources.has(iframeIndex) || !isTrustedEmbed(attribs.src, players)) {
                    return { tagName: DROP, attribs: {} };
                }
                return { tagName, attribs };
            },
            a: (tagName, attribs) => {
                if (!options.rewriteLink || !attribs.href)
                    return { tagName, attribs };
                const next = options.rewriteLink(attribs.href);
                if (next === undefined)
                    return { tagName, attribs };
                if (next === null)
                    return { tagName: UNWRAP, attribs: {} };
                return { tagName, attribs: { ...attribs, href: next } };
            },
            img: (tagName, attribs) => {
                var _a;
                const next = (_a = options.rewriteImage) === null || _a === void 0 ? void 0 : _a.call(options, attribs);
                return { tagName, attribs: next || attribs };
            },
        },
    });
}
// Every `<img>` of the body with its attributes, in document order (for the library
// figures of guide/complete-integration.md, "Images in detail").
function imagesOf(html) {
    const found = [];
    const parser = new htmlparser2_1.Parser({
        onopentag(name, attribs) {
            if (name === 'img')
                found.push(attribs);
        },
    }, { decodeEntities: true, lowerCaseAttributeNames: true, lowerCaseTags: true });
    parser.write(html);
    parser.end();
    return found;
}
// Plain text for titles, excerpts and SEO fields (guide/complete-integration.md, "SEO and
// other fields": strip tags and collapse whitespace).
function plainText(value, maxLength) {
    if (typeof value !== 'string')
        return '';
    const text = (0, sanitize_html_1.default)(value, { allowedTags: [], allowedAttributes: {} })
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        .replace(/\s+/g, ' ')
        .trim();
    if (maxLength && [...text].length > maxLength)
        return [...text].slice(0, maxLength).join('');
    return text;
}
