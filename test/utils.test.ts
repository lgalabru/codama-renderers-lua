import {
    accountLinkNode,
    bytesTypeNode,
    bytesValueNode,
    constantDiscriminatorNode,
    constantValueNode,
    definedTypeLinkNode,
    fieldDiscriminatorNode,
    instructionArgumentNode,
    instructionLinkNode,
    numberTypeNode,
    numberValueNode,
    pdaLinkNode,
    programLinkNode,
    resolverValueNode,
    sizeDiscriminatorNode,
    stringValueNode,
} from '@codama/nodes';
import { describe, expect, test } from 'vitest';

import { getTypeManifestVisitor, ImportMap } from '../src';
import {
    getBytesFromBytesValueNode,
    getDiscriminatorConstants,
    getImportFromFactory,
    luaDocComment,
    luaStringLiteral,
    renderConstantBytes,
    upperSnakeCase,
} from '../src/utils';

describe('codecs', () => {
    test('getBytesFromBytesValueNode decodes every supported encoding', () => {
        expect(getBytesFromBytesValueNode(bytesValueNode('utf8', 'ab'))).toEqual(new Uint8Array([0x61, 0x62]));
        expect(getBytesFromBytesValueNode(bytesValueNode('base16', '01ff'))).toEqual(new Uint8Array([0x01, 0xff]));
        expect(getBytesFromBytesValueNode(bytesValueNode('base58', '21'))).toEqual(new Uint8Array([58]));
        expect(getBytesFromBytesValueNode(bytesValueNode('base64', 'AQI='))).toEqual(new Uint8Array([0x01, 0x02]));
    });
});

describe('linkOverrides', () => {
    test('it resolves default module paths per link kind', () => {
        const getImportFrom = getImportFromFactory({});
        expect(getImportFrom(accountLinkNode('myAccount'))).toBe('accounts.my_account');
        expect(getImportFrom(definedTypeLinkNode('myType'))).toBe('types.my_type');
        expect(getImportFrom(instructionLinkNode('doIt'))).toBe('instructions.do_it');
        expect(getImportFrom(pdaLinkNode('myPda'))).toBe('accounts.my_pda');
        expect(getImportFrom(programLinkNode('myProgram'))).toBe('programs');
        expect(getImportFrom(resolverValueNode('myResolver'))).toBe('hooked');
    });

    test('it honors overrides', () => {
        const getImportFrom = getImportFromFactory({
            accounts: { myAccount: 'custom.account' },
            definedTypes: { myType: 'custom.type' },
            instructions: { doIt: 'custom.ix' },
            pdas: { myPda: 'custom.pda' },
            programs: { myProgram: 'custom.programs' },
            resolvers: { myResolver: 'custom.hooked' },
        });
        expect(getImportFrom(accountLinkNode('myAccount'))).toBe('custom.account');
        expect(getImportFrom(definedTypeLinkNode('myType'))).toBe('custom.type');
        expect(getImportFrom(instructionLinkNode('doIt'))).toBe('custom.ix');
        expect(getImportFrom(pdaLinkNode('myPda'))).toBe('custom.pda');
        expect(getImportFrom(programLinkNode('myProgram'))).toBe('custom.programs');
        expect(getImportFrom(resolverValueNode('myResolver'))).toBe('custom.hooked');
    });

    test('it rejects unexpected node kinds', () => {
        const getImportFrom = getImportFromFactory({});
        expect(() => getImportFrom({ kind: 'unexpectedNode' } as never)).toThrow();
    });
});

describe('render helpers', () => {
    test('luaDocComment', () => {
        expect(luaDocComment([])).toBe('');
        expect(luaDocComment(['First line', ''])).toBe('-- First line\n--\n');
    });

    test('upperSnakeCase', () => {
        expect(upperSnakeCase('myAccount')).toBe('MY_ACCOUNT');
        expect(upperSnakeCase('already_snake')).toBe('ALREADY_SNAKE');
    });

    test('luaStringLiteral', () => {
        expect(luaStringLiteral('abc')).toBe('"abc"');
        expect(luaStringLiteral([0x00, 0x31])).toBe('"\\0001"');
        expect(luaStringLiteral(new Uint8Array([0x22, 0x5c, 0x7f]))).toBe('"\\"\\\\\\127"');
    });
});

describe('ImportMap', () => {
    test('add, remove, isEmpty and the imports getter', () => {
        const map = new ImportMap();
        expect(map.isEmpty()).toBe(true);
        map.add('shared.borsh');
        map.add(['programs', 'types.foo']);
        expect(map.isEmpty()).toBe(false);
        expect([...map.imports].sort()).toEqual(['programs', 'shared.borsh', 'types.foo']);
        map.remove('types.foo');
        map.remove(['programs']);
        expect([...map.imports]).toEqual(['shared.borsh']);
    });

    test('mergeWithManifest', () => {
        const map = new ImportMap().mergeWithManifest({
            codec: '_borsh.u8',
            docType: 'u8',
            imports: new ImportMap().add('shared.borsh'),
        });
        expect([...map.imports]).toEqual(['shared.borsh']);
    });

    test('localName falls back to underscore-joined paths', () => {
        expect(ImportMap.localName('programs')).toBe('_programs');
        expect(ImportMap.localName('shared.borsh')).toBe('_borsh');
        expect(ImportMap.localName('custom.module.path')).toBe('_custom_module_path');
    });
});

describe('discriminatorConstant', () => {
    const typeManifestVisitor = getTypeManifestVisitor({ getImportFrom: getImportFromFactory({}) });
    const scopeOf = (fields: ReturnType<typeof instructionArgumentNode>[]) => ({
        fields,
        getImportFrom: getImportFromFactory({}),
        typeManifestVisitor,
    });

    test('field discriminators render the field default value', () => {
        const fields = [
            instructionArgumentNode({
                defaultValue: numberValueNode(2),
                defaultValueStrategy: 'omitted',
                name: 'discriminator',
                type: numberTypeNode('u32'),
            }),
        ];
        const { render } = getDiscriminatorConstants({
            discriminatorNodes: [fieldDiscriminatorNode('discriminator')],
            ...scopeOf(fields),
        });
        expect(render).toBe('M.DISCRIMINATOR = _borsh.encode(_borsh.u32, 2)');
    });

    test('field discriminators without a default value render nothing', () => {
        const fields = [instructionArgumentNode({ name: 'discriminator', type: numberTypeNode('u32') })];
        const { render } = getDiscriminatorConstants({
            discriminatorNodes: [fieldDiscriminatorNode('discriminator'), fieldDiscriminatorNode('missing')],
            ...scopeOf(fields),
        });
        expect(render).toBe('');
    });

    test('constant discriminators are numbered after the first', () => {
        const constant = (byte: number) =>
            constantDiscriminatorNode(constantValueNode(bytesTypeNode(), bytesValueNode('base16', `0${byte}`)));
        const { render } = getDiscriminatorConstants({
            discriminatorNodes: [constant(1), constant(2)],
            ...scopeOf([]),
        });
        expect(render).toBe('M.DISCRIMINATOR = "\\001"\nM.DISCRIMINATOR_2 = "\\002"');
    });

    test('other discriminator kinds are ignored', () => {
        const { render } = getDiscriminatorConstants({
            discriminatorNodes: [sizeDiscriminatorNode(8)],
            ...scopeOf([]),
        });
        expect(render).toBe('');
    });

    test('renderConstantBytes renders strings verbatim and encodes numbers', () => {
        const scope = { getImportFrom: getImportFromFactory({}), typeManifestVisitor };
        expect(renderConstantBytes(bytesTypeNode(), stringValueNode('seed'), scope).render).toBe('"seed"');
        expect(renderConstantBytes(numberTypeNode('u64'), numberValueNode(42), scope).render).toBe(
            '_borsh.encode(_borsh.u64, 42)',
        );
    });
});
