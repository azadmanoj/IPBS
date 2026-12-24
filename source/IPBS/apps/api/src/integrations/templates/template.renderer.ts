import { Injectable } from '@nestjs/common';

export interface RenderResult {
  text: string;
  /** Placeholders that had no value – rendered as empty strings. */
  missing: string[];
}

export const PLACEHOLDER = /\{\{\s*([A-Za-z_][A-Za-z0-9_.]*)\s*\}\}/g;

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);

function lookup(vars: Record<string, unknown>, path: string): string | undefined {
  let cur: unknown = vars;
  for (const part of path.split('.')) {
    if (cur === null || typeof cur !== 'object' || !Object.prototype.hasOwnProperty.call(cur, part)) return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  if (cur instanceof Date) return cur.toISOString();
  if (typeof cur === 'string' || typeof cur === 'number' || typeof cur === 'boolean' || typeof cur === 'bigint') return String(cur);
  return undefined;
}

/** `{{placeholder}}` substitution. Single pass (values are never re-expanded); unknown placeholders become '' and are reported. */
@Injectable()
export class TemplateRenderer {
  render(template: string, vars: Record<string, unknown>, opts: { singleLine?: boolean } = {}): RenderResult {
    const missing = new Set<string>();
    let text = template.replace(PLACEHOLDER, (_m, name: string) => {
      const value = lookup(vars, name);
      if (value === undefined) missing.add(name);
      return value ?? '';
    });
    if (opts.singleLine) text = text.replace(/[\r\n]+/g, ' ').trim();
    return { text, missing: [...missing] };
  }

  /** HTML rendering: both the template text and the substituted values are escaped; line breaks become <br>. */
  renderHtml(template: string, vars: Record<string, unknown>): RenderResult {
    const missing = new Set<string>();
    let out = '';
    let last = 0;
    for (const m of template.matchAll(PLACEHOLDER)) {
      out += escapeHtml(template.slice(last, m.index));
      const value = lookup(vars, m[1]);
      if (value === undefined) missing.add(m[1]);
      out += escapeHtml(value ?? '');
      last = (m.index ?? 0) + m[0].length;
    }
    out += escapeHtml(template.slice(last));
    return { text: out.replace(/\r?\n/g, '<br>\n'), missing: [...missing] };
  }

  /** Placeholder names used by a template body. */
  placeholders(template: string): string[] {
    return [...new Set([...template.matchAll(PLACEHOLDER)].map((m) => m[1]))];
  }
}
