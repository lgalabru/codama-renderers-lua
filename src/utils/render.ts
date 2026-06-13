import { dirname as pathDirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { camelCase, kebabCase, pascalCase, snakeCase, titleCase } from '@codama/nodes';
import nunjucks, { ConfigureOptions as NunJucksOptions } from 'nunjucks';

/** Renders a list of doc lines as Lua comments. */
export function luaDocComment(docs: string[]): string {
    if (docs.length <= 0) return '';
    // Trim each line so empty doc lines do not produce trailing whitespace.
    const lines = docs.map(doc => `-- ${doc}`.trimEnd());
    return `${lines.join('\n')}\n`;
}

/** Converts a name to a Lua constant name (upper snake case). */
export function upperSnakeCase(name: string): string {
    return snakeCase(name).toUpperCase();
}

/**
 * Renders raw bytes as a Lua double-quoted string literal.
 * Printable ASCII characters are kept as-is; everything else uses
 * 3-digit decimal escapes (always padded so following digits are unambiguous).
 */
export function luaStringLiteral(bytes: Uint8Array | number[] | string): string {
    let byteValues: number[];
    if (typeof bytes === 'string') {
        byteValues = Array.from(new TextEncoder().encode(bytes));
    } else {
        byteValues = Array.from(bytes);
    }
    const parts = byteValues.map(b => {
        if (b === 0x22) return '\\"'; // "
        if (b === 0x5c) return '\\\\'; // \
        if (b >= 0x20 && b <= 0x7e) return String.fromCharCode(b);
        return `\\${b.toString(10).padStart(3, '0')}`;
    });
    return `"${parts.join('')}"`;
}

export const render = (template: string, context?: object, options?: NunJucksOptions): string => {
    // @ts-expect-error import.meta will be used in the right environment.
    const dirname = __ESM__ ? pathDirname(fileURLToPath(import.meta.url)) : __dirname;
    const templates = __TEST__ ? join(dirname, '..', '..', 'public', 'templates') : join(dirname, 'templates'); // Path to templates from bundled output file.
    const env = nunjucks.configure(templates, { autoescape: false, trimBlocks: true, ...options });
    env.addFilter('pascalCase', pascalCase);
    env.addFilter('camelCase', camelCase);
    env.addFilter('snakeCase', snakeCase);
    env.addFilter('kebabCase', kebabCase);
    env.addFilter('titleCase', titleCase);
    env.addFilter('upperSnakeCase', upperSnakeCase);
    env.addFilter('upper', (str: string) => str.toUpperCase());
    env.addFilter('luaDocComment', (docs: string[]) => luaDocComment(docs));
    return env.render(template, context);
};
