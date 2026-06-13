import { TypeManifest } from './getTypeManifestVisitor';

/**
 * Tracks the Lua modules required by a generated file.
 *
 * Module keys are paths relative to the generated root using dot notation
 * (e.g. `shared.borsh`, `types.fee_tier`, `programs`). Each module is bound
 * to a deterministic local variable name, e.g.:
 *
 *     local _borsh = require('shared.borsh')
 *     local _type_fee_tier = require('types.fee_tier')
 */
export class ImportMap {
    protected readonly _imports: Set<string> = new Set();

    get imports(): Set<string> {
        return this._imports;
    }

    add(imports: Set<string> | string[] | string): ImportMap {
        const newImports = typeof imports === 'string' ? [imports] : imports;
        newImports.forEach(i => this._imports.add(i));
        return this;
    }

    remove(imports: Set<string> | string[] | string): ImportMap {
        const importsToRemove = typeof imports === 'string' ? [imports] : imports;
        importsToRemove.forEach(i => this._imports.delete(i));
        return this;
    }

    mergeWith(...others: ImportMap[]): ImportMap {
        others.forEach(other => {
            this.add(other._imports);
        });
        return this;
    }

    mergeWithManifest(manifest: TypeManifest): ImportMap {
        return this.mergeWith(manifest.imports);
    }

    isEmpty(): boolean {
        return this._imports.size === 0;
    }

    /** Returns the local variable name a module is bound to in generated code. */
    static localName(modulePath: string): string {
        const segments = modulePath.split('.');
        if (segments[0] === 'shared') return `_${segments[1]}`;
        if (segments[0] === 'types') return `_type_${segments[1]}`;
        if (segments[0] === 'accounts') return `_account_${segments[1]}`;
        if (segments[0] === 'instructions') return `_ix_${segments[1]}`;
        return `_${segments.join('_')}`;
    }

    /**
     * Renders the `local x = require('...')` block.
     * @param modulePrefix Prefix prepended to every module path (e.g. `myclient.`).
     * @param selfModule Optional module path of the file being rendered, removed to avoid self-requires.
     */
    toString(modulePrefix: string = '', selfModule?: string): string {
        const sorted = [...this._imports].filter(i => i !== selfModule).sort();
        return sorted
            .map(i => `local ${ImportMap.localName(i)} = require('${modulePrefix}${i}')`)
            .join('\n');
    }
}
