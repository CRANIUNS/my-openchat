import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractCitationsFromChatPayload,
  extractDomainLabel,
  isSafeCitationUrl,
  isSafeMarkdownHref,
  isSafeMediaSrc,
  mergeCitations,
  parseSearchEndpointResponse,
} from './search.ts';

describe('search & citation utilities', () => {
  it('validates safe HTTP(S) citation URLs and rejects unsafe schemes', () => {
    assert.equal(isSafeCitationUrl('https://openai.com/docs'), true);
    assert.equal(isSafeCitationUrl('http://localhost:8080/test'), true);
    assert.equal(isSafeCitationUrl('javascript:alert(1)'), false);
    assert.equal(isSafeCitationUrl('data:text/html,hi'), false);
    assert.equal(isSafeCitationUrl('not-a-url'), false);
    assert.equal(extractDomainLabel('https://www.example.com/path?a=1'), 'example.com');
  });

  it('validates markdown links and media image sources against XSS payloads', () => {
    assert.equal(isSafeMarkdownHref('https://openchat.example.com'), true);
    assert.equal(isSafeMarkdownHref('mailto:owner@example.com'), true);
    assert.equal(isSafeMarkdownHref('#section-1'), true);
    assert.equal(isSafeMarkdownHref('javascript:alert(1)'), false);
    assert.equal(isSafeMarkdownHref('vbscript:msgbox(1)'), false);
    assert.equal(isSafeMarkdownHref('data:text/html,<script>alert(1)</script>'), false);

    assert.equal(isSafeMediaSrc('https://cdn.example.com/photo.png'), true);
    assert.equal(isSafeMediaSrc('blob:https://app.example.com/1234'), true);
    assert.equal(isSafeMediaSrc('data:image/png;base64,iVBORw0KGgo='), true);
    assert.equal(isSafeMediaSrc('data:image/svg+xml;base64,PHN2Zz4='), false);
    assert.equal(isSafeMediaSrc('javascript:alert(1)'), false);
  });

  it('extracts and enriches citations from Perplexity and OpenAI annotation payloads', () => {
    const payload = {
      citations: ['https://example.com/a', 'https://example.com/b', 'javascript:evil()'],
      search_results: [
        {
          title: 'Artigo A',
          url: 'https://example.com/a',
          snippet: 'Resumo do artigo A',
          date: '2026-01-10',
        },
      ],
      choices: [
        {
          message: {
            content: 'Texto com fontes.',
            annotations: [
              {
                type: 'url_citation',
                url_citation: {
                  url: 'https://docs.python.org/3/',
                  title: 'Python Docs',
                  start_index: 0,
                  end_index: 5,
                },
              },
            ],
          },
        },
      ],
    };

    const citations = extractCitationsFromChatPayload(payload);
    assert.equal(citations.length, 3);
    assert.equal(citations[0].url, 'https://example.com/a');
    assert.equal(citations[0].title, 'Artigo A');
    assert.equal(citations[0].snippet, 'Resumo do artigo A');
    assert.equal(citations[2].url, 'https://docs.python.org/3/');
    assert.equal(citations[2].title, 'Python Docs');
  });

  it('parses dedicated POST /v1/search response formats', () => {
    const parsed = parseSearchEndpointResponse({
      answer: 'Resumo encontrado na web.',
      model: 'sonar-search',
      results: [
        {
          title: 'Documentação Oficial',
          url: 'https://vitest.dev/guide/',
          snippet: 'Guia de testes rápidos.',
          score: 0.94,
        },
        {
          title: 'Duplicado',
          url: 'https://vitest.dev/guide/',
        },
      ],
    });

    assert.equal(parsed.answer, 'Resumo encontrado na web.');
    assert.equal(parsed.model, 'sonar-search');
    assert.equal(parsed.results.length, 1);
    assert.equal(parsed.results[0].title, 'Documentação Oficial');
    assert.equal(parsed.citations.length, 1);
    assert.equal(parsed.citations[0].domain, 'vitest.dev');
  });

  it('merges streaming citation chunks without duplicating URLs', () => {
    const merged = mergeCitations(
      [{ url: 'https://a.dev', domain: 'a.dev' }],
      [
        { url: 'https://a.dev', title: 'Site A', domain: 'a.dev' },
        { url: 'https://b.dev', title: 'Site B', domain: 'b.dev' },
      ]
    );
    assert.equal(merged.length, 2);
    assert.equal(merged[0].title, 'Site A');
    assert.equal(merged[1].url, 'https://b.dev');
  });
});
