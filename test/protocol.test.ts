import { describe, expect, it } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { verifySignature } from '../server/src/lib/signature';
import { sanitizeArticleHtml, plainText, isTrustedEmbed } from '../server/src/lib/sanitize';
import { requestedMode, isOlder, answerOf } from '../server/src/lib/publication';

// The contract's signature vectors (examples/vectors/webhook-signature.json). The copy in
// test/ is the one of the pinned contract tag; `tdkit docs` puts the same file into
// .tribunedesk/cms-api@<tag>/.
const vectorsPath = path.join(__dirname, 'webhook-signature.json');
const vectors = JSON.parse(readFileSync(vectorsPath, 'utf8'));

describe('webhook signature (guide/1-article-delivery.md, Verifying the signature)', () => {
  for (const v of vectors.vectors) {
    it(`${v.name}: ${v.valid ? 'accepted' : 'refused'}`, () => {
      const ok = verifySignature(
        [v.verify_with],
        {
          id: v.headers['webhook-id'],
          timestamp: v.headers['webhook-timestamp'],
          signature: v.headers['webhook-signature'],
        },
        Buffer.from(v.body_base64, 'base64'),
        v.now
      );
      expect(ok).toBe(v.valid);
    });
  }

  it('refuses a request without headers', () => {
    expect(verifySignature(['whsec_C2FVsBQIhrscChlQIMV+b5sSYspob7oD'], {}, Buffer.from('{}'), 0)).toBe(false);
  });
});

describe('HTML filter (guide/complete-integration.md, Filtering the HTML)', () => {
  const unsafe = [
    '<img src="x" onerror="alert(1)">',
    '<a href="javascript:alert(1)">a</a>',
    '<a href="JaVa&#115;cript:alert(1)">b</a>',
    '<svg onload="alert(1)"><circle/></svg>',
    '<iframe src="https://www.youtube.com.example.net/embed/x"></iframe>',
    '<iframe src="https://evil.example/x" title="https://www.youtube.com/embed/x"></iframe>',
    '<script>alert(1)</script>',
    '<a href="data:text/html;base64,PHNjcmlwdD4=">c</a>',
  ];

  it('removes every unsafe sample', () => {
    const out = sanitizeArticleHtml(`<p>before</p>${unsafe.join('\n')}<p>after</p>`);
    expect(out).not.toMatch(/onerror|onload|javascript:|data:|<svg|<script|alert\(1\)|evil\.example|youtube\.com\.example/i);
    expect(out).toContain('<p>before</p>');
    expect(out).toContain('<p>after</p>');
  });

  it('removes an iframe without </iframe> from an untrusted host', () => {
    const out = sanitizeArticleHtml('<p>text</p><iframe src="https://evil.example/x">');
    expect(out).not.toContain('iframe');
    expect(out).toContain('<p>text</p>');
  });

  it('removes an iframe with two src attributes', () => {
    const out = sanitizeArticleHtml('<iframe src="https://www.youtube.com/embed/a" src="https://evil.example/"></iframe>');
    expect(out).not.toContain('iframe');
  });

  it('keeps the safe samples', () => {
    const yt = '<iframe src="https://www.youtube.com/embed/abc" width="560" height="315" allowfullscreen title="Video"></iframe>';
    const fig =
      '<figure class="alignleft"><img src="https://media.example.com/a.jpg" data-td-asset-id="a1" data-td-cms-media-id="42" alt="x" /></figure>';
    const link = '<a href="https://example.com/" target="_blank" rel="noopener">link</a>';
    const out = sanitizeArticleHtml(yt + fig + link);
    expect(out).toContain('src="https://www.youtube.com/embed/abc"');
    expect(out).toContain('data-td-asset-id="a1"');
    expect(out).toContain('data-td-cms-media-id="42"');
    expect(out).toContain('class="alignleft"');
    expect(out).toContain('target="_blank"');
  });

  it('checks embeds on the parsed address', () => {
    expect(isTrustedEmbed('https://www.youtube.com/embed/x')).toBe(true);
    expect(isTrustedEmbed('http://www.youtube.com/embed/x')).toBe(false);
    expect(isTrustedEmbed('https://www.youtube.com/watch?v=x')).toBe(false);
    expect(isTrustedEmbed('https://user@www.youtube.com/embed/x')).toBe(false);
  });

  it('rewrites placeholder links or keeps only their text', () => {
    const html = '<p><a href="https://td.example/a/1">one</a> <a href="https://td.example/a/2">two</a></p>';
    const out = sanitizeArticleHtml(html, {
      rewriteLink: (href) => (href.endsWith('/1') ? 'https://site.example/one' : href.endsWith('/2') ? null : undefined),
    });
    expect(out).toBe('<p><a href="https://site.example/one">one</a> two</p>');
  });

  it('makes plain text', () => {
    expect(plainText('<b>A &amp; B</b>\n  C')).toBe('A & B C');
    expect(plainText('Zażółć gęślą jaźń — „test”')).toBe('Zażółć gęślą jaźń — „test”');
  });
});

describe('publication mode (guide/1-article-delivery.md, Publication mode)', () => {
  const now = new Date('2026-11-28T12:00:00Z');
  it('reads the modes', () => {
    expect(requestedMode(undefined, false, now)).toEqual({ mode: 'none' });
    expect(requestedMode({ mode: 'draft' }, false, now)).toEqual({ mode: 'draft' });
    expect(requestedMode({ mode: 'publish' }, false, now)).toEqual({ mode: 'publish' });
    expect(requestedMode({ mode: 'schedule', at: '2026-11-29T10:00:00Z' }, false, now)).toEqual({
      mode: 'schedule',
      at: new Date('2026-11-29T10:00:00Z'),
    });
  });
  it('publishes a schedule already past and ignores an at without an offset', () => {
    expect(requestedMode({ mode: 'schedule', at: '2026-11-27T10:00:00Z' }, false, now)).toEqual({ mode: 'publish' });
    expect(requestedMode({ mode: 'schedule', at: '2026-11-29T10:00:00' }, false, now)).toEqual({ mode: 'none' });
  });
  it('lets the site keep Tribune Desk from publishing', () => {
    expect(requestedMode({ mode: 'publish' }, true, now)).toEqual({ mode: 'none' });
    expect(requestedMode({ mode: 'schedule', at: '2026-11-29T10:00:00Z' }, true, now)).toEqual({ mode: 'none' });
    expect(requestedMode({ mode: 'draft' }, true, now)).toEqual({ mode: 'draft' });
  });
  it('orders sends and answers the state', () => {
    expect(isOlder('2026-11-01T10:00:00Z', '2026-11-01T11:00:00Z')).toBe(true);
    expect(isOlder('2026-11-01T11:00:00Z', '2026-11-01T11:00:00Z')).toBe(false);
    expect(answerOf({ status: 'draft' })).toEqual({ status: 'draft', at: null });
  });
});

it('the vectors file is the contract copy', () => {
  expect(existsSync(vectorsPath)).toBe(true);
  expect(vectors.tolerance_seconds).toBe(300);
});
