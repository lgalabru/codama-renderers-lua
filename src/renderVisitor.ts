import { logWarn } from '@codama/errors';
import { deleteDirectory, writeRenderMapVisitor } from '@codama/renderers-core';
import { rootNodeVisitor, visit } from '@codama/visitors-core';
import { spawnSync } from 'child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { GetRenderMapOptions, getRenderMapVisitor } from './getRenderMapVisitor';

export type RenderOptions = GetRenderMapOptions & {
    deleteFolderBeforeRendering?: boolean;
    formatCode?: boolean;
};

export function renderVisitor(path: string, options: RenderOptions = {}) {
    return rootNodeVisitor(root => {
        // Delete existing generated folder.
        if (options.deleteFolderBeforeRendering ?? true) {
            deleteDirectory(path);
        }

        // Render the new files.
        visit(root, writeRenderMapVisitor(getRenderMapVisitor(options), path));

        // Syntax-check the generated Lua code with `luac -p` when available.
        if (options.formatCode ?? true) {
            const luaFiles = collectLuaFiles(path);
            if (luaFiles.length > 0) {
                runSyntaxChecker('luac', ['-p', ...luaFiles]);
            }
        }
    });
}

function collectLuaFiles(dir: string): string[] {
    let entries;
    try {
        entries = readdirSync(dir, { withFileTypes: true });
    } catch {
        return [];
    }
    return entries.flatMap(entry => {
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory()) return collectLuaFiles(fullPath);
        return entry.name.endsWith('.lua') ? [fullPath] : [];
    });
}

function runSyntaxChecker(cmd: string, args: string[]) {
    const { stderr, error, status } = spawnSync(cmd, args);
    if (error?.message?.includes('ENOENT')) {
        logWarn(`Could not find ${cmd}, skipping syntax check.`);
        return;
    }
    if (status !== 0 && stderr && stderr.length > 0) {
        throw new Error(`(luac) Generated Lua code failed the syntax check:\n${stderr.toString()}`);
    }
}
