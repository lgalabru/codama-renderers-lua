import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
    numberTypeNode,
    programNode,
    rootNode,
    structFieldTypeNode,
    structTypeNode,
    accountNode,
} from '@codama/nodes';
import { visit } from '@codama/visitors-core';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { renderVisitor } from '../src';

const testRoot = () =>
    rootNode(
        programNode({
            accounts: [
                accountNode({
                    data: structTypeNode([structFieldTypeNode({ name: 'count', type: numberTypeNode('u64') })]),
                    name: 'counter',
                }),
            ],
            name: 'myProgram',
            publicKey: '11111111111111111111111111111111',
            version: '1.0.0',
        }),
    );

describe('renderVisitor', () => {
    let dir: string;

    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'renderers-lua-test-'));
    });

    afterEach(() => {
        rmSync(dir, { force: true, recursive: true });
    });

    test('it writes the generated client to disk and syntax-checks it', () => {
        const out = join(dir, 'generated');
        visit(testRoot(), renderVisitor(out, { formatCode: true }));
        const entries = readdirSync(out).sort();
        expect(entries).toEqual(['accounts', 'init.lua', 'programs.lua', 'shared']);
        expect(readdirSync(join(out, 'shared')).sort()).toEqual([
            'bigint.lua',
            'borsh.lua',
            'pda.lua',
            'pubkey.lua',
            'sha256.lua',
        ]);
    });

    test('it deletes the target directory first by default', () => {
        const out = join(dir, 'generated');
        mkdirSync(out, { recursive: true });
        writeFileSync(join(out, 'stale.lua'), '-- stale\n');
        visit(testRoot(), renderVisitor(out, { formatCode: false }));
        expect(readdirSync(out)).not.toContain('stale.lua');
    });

    test('it surfaces luac failures for invalid Lua files', () => {
        const out = join(dir, 'generated');
        mkdirSync(out, { recursive: true });
        writeFileSync(join(out, 'broken.lua'), 'this is not lua (\n');
        expect(() =>
            visit(testRoot(), renderVisitor(out, { deleteFolderBeforeRendering: false, formatCode: true })),
        ).toThrow('failed the syntax check');
    });

    test('it keeps invalid pre-existing files when formatCode is disabled', () => {
        const out = join(dir, 'generated');
        mkdirSync(out, { recursive: true });
        writeFileSync(join(out, 'broken.lua'), 'this is not lua (\n');
        visit(testRoot(), renderVisitor(out, { deleteFolderBeforeRendering: false, formatCode: false }));
        expect(readdirSync(out)).toContain('broken.lua');
    });

    test('it skips the syntax check gracefully when luac is missing', () => {
        const out = join(dir, 'generated');
        const originalPath = process.env.PATH;
        process.env.PATH = '';
        try {
            visit(testRoot(), renderVisitor(out, { formatCode: true }));
        } finally {
            process.env.PATH = originalPath;
        }
        expect(readdirSync(out)).toContain('init.lua');
    });
});
