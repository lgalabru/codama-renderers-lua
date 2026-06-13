import {
    accountNode,
    constantPdaSeedNode,
    definedTypeNode,
    enumTypeNode,
    enumEmptyVariantTypeNode,
    enumStructVariantTypeNode,
    errorNode,
    fieldDiscriminatorNode,
    instructionAccountNode,
    instructionArgumentNode,
    instructionNode,
    numberTypeNode,
    numberValueNode,
    pdaLinkNode,
    pdaNode,
    programIdValueNode,
    programNode,
    publicKeyTypeNode,
    rootNode,
    stringTypeNode,
    stringValueNode,
    structFieldTypeNode,
    structTypeNode,
    variablePdaSeedNode,
} from '@codama/nodes';
import { visit } from '@codama/visitors-core';
import { describe, expect, test, vi } from 'vitest';

import { getRenderMapVisitor } from '../src';
import { ImportMap } from '../src';
import { luaStringLiteral, upperSnakeCase } from '../src/utils';

const testProgram = () =>
    programNode({
        accounts: [
            accountNode({
                data: structTypeNode([
                    structFieldTypeNode({ name: 'authority', type: publicKeyTypeNode() }),
                    structFieldTypeNode({ name: 'amount', type: numberTypeNode('u64') }),
                ]),
                name: 'myAccount',
            }),
        ],
        definedTypes: [
            definedTypeNode({
                name: 'myEnum',
                type: enumTypeNode([enumEmptyVariantTypeNode('one'), enumEmptyVariantTypeNode('two')]),
            }),
        ],
        errors: [],
        instructions: [
            instructionNode({
                accounts: [
                    instructionAccountNode({ isSigner: true, isWritable: true, name: 'payer' }),
                ],
                arguments: [
                    instructionArgumentNode({
                        defaultValue: numberValueNode(7),
                        defaultValueStrategy: 'omitted',
                        name: 'discriminator',
                        type: numberTypeNode('u8'),
                    }),
                    instructionArgumentNode({ name: 'amount', type: numberTypeNode('u64') }),
                ],
                discriminators: [fieldDiscriminatorNode('discriminator')],
                name: 'doIt',
            }),
        ],
        name: 'myProgram',
        publicKey: '11111111111111111111111111111111',
        version: '1.0.0',
    });

function renderMapToRecord(root: Parameters<typeof visit>[0]): Map<string, string> {
    const renderMap = visit(root, getRenderMapVisitor()) as unknown as Map<
        string,
        string | { content: string }
    >;
    const result = new Map<string, string>();
    renderMap.forEach((value, key) => {
        result.set(key, typeof value === 'string' ? value : value.content);
    });
    return result;
}

describe('getRenderMapVisitor', () => {
    test('it renders all the expected files', () => {
        const files = renderMapToRecord(rootNode(testProgram()));
        const paths = [...files.keys()].sort();
        expect(paths).toEqual([
            'accounts/my_account.lua',
            'init.lua',
            'instructions/do_it.lua',
            'programs.lua',
            'shared/bigint.lua',
            'shared/borsh.lua',
            'shared/pda.lua',
            'shared/pubkey.lua',
            'shared/sha256.lua',
            'types/my_enum.lua',
        ]);
    });

    test('it renders accounts with field-by-field codecs', () => {
        const files = renderMapToRecord(rootNode(testProgram()));
        const account = files.get('accounts/my_account.lua')!;
        expect(account).toContain("local _borsh = require('shared.borsh')");
        expect(account).toContain("_borsh.pubkey.write(v['authority'], out)");
        expect(account).toContain("v['amount'], pos = _borsh.u64.read(data, pos)");
    });

    test('it renders omitted instruction arguments as constants', () => {
        const files = renderMapToRecord(rootNode(testProgram()));
        const instruction = files.get('instructions/do_it.lua')!;
        expect(instruction).toContain('M.DISCRIMINATOR = _borsh.encode(_borsh.u8, 7)');
        expect(instruction).toContain('_borsh.u8.write(7, out)');
        expect(instruction).toContain("pubkey = accounts['payer'],\n        is_signer = true,\n        is_writable = true,");
        expect(instruction).toContain('program_id = _programs.MY_PROGRAM_PROGRAM_ID');
    });

    test('it renders scalar enums as integer constants', () => {
        const files = renderMapToRecord(rootNode(testProgram()));
        const enumFile = files.get('types/my_enum.lua')!;
        expect(enumFile).toContain('M.ONE = 0');
        expect(enumFile).toContain('M.TWO = 1');
        expect(enumFile).toContain('M.CODEC = _borsh.u8');
    });

    test('it bakes the module prefix into requires', () => {
        const renderMap = visit(rootNode(testProgram()), getRenderMapVisitor({ modulePrefix: 'myclient' })) as unknown as Map<
            string,
            string | { content: string }
        >;
        const files = new Map<string, string>();
        renderMap.forEach((value, key) => files.set(key, typeof value === 'string' ? value : value.content));
        expect(files.get('accounts/my_account.lua')!).toContain("require('myclient.shared.borsh')");
        expect(files.get('init.lua')!).toContain("require('myclient.programs')");
        expect(files.get('shared/pda.lua')!).toContain("require('myclient.shared.sha256')");
    });
});

describe('getRenderMapVisitor (extended fixtures)', () => {
    const extendedProgram = () =>
        programNode({
            accounts: [
                accountNode({
                    data: structTypeNode([
                        structFieldTypeNode({
                            defaultValue: numberValueNode(9),
                            defaultValueStrategy: 'omitted',
                            name: 'discriminator',
                            type: numberTypeNode('u8'),
                        }),
                        structFieldTypeNode({ name: 'authority', type: publicKeyTypeNode() }),
                        structFieldTypeNode({
                            defaultValue: numberValueNode(1),
                            name: 'count',
                            type: numberTypeNode('u64'),
                        }),
                    ]),
                    discriminators: [fieldDiscriminatorNode('discriminator')],
                    name: 'counter',
                    pda: pdaLinkNode('counter'),
                }),
            ],
            definedTypes: [
                definedTypeNode({
                    name: 'command',
                    type: enumTypeNode([
                        enumEmptyVariantTypeNode('ping'),
                        enumStructVariantTypeNode(
                            'move',
                            structTypeNode([structFieldTypeNode({ name: 'x', type: numberTypeNode('i32') })]),
                        ),
                    ]),
                }),
                definedTypeNode({ name: 'myAlias', type: numberTypeNode('u64') }),
                definedTypeNode({
                    name: 'myStruct',
                    type: structTypeNode([
                        structFieldTypeNode({ name: 'authority', type: publicKeyTypeNode() }),
                        structFieldTypeNode({
                            defaultValue: numberValueNode(3),
                            name: 'speed',
                            type: numberTypeNode('u16'),
                        }),
                        structFieldTypeNode({
                            defaultValue: numberValueNode(1),
                            defaultValueStrategy: 'omitted',
                            name: 'version',
                            type: numberTypeNode('u8'),
                        }),
                    ]),
                }),
            ],
            errors: [
                errorNode({ code: 6001, message: 'Worse thing happened.', name: 'worseThing' }),
                errorNode({ code: 6000, message: 'Bad thing happened.', name: 'badThing' }),
            ],
            instructions: [
                instructionNode({
                    accounts: [
                        instructionAccountNode({ isSigner: true, isWritable: true, name: 'payer' }),
                        instructionAccountNode({ isSigner: 'either', isWritable: false, name: 'amount' }),
                    ],
                    arguments: [instructionArgumentNode({ name: 'amount', type: numberTypeNode('u64') })],
                    name: 'conflicting',
                }),
            ],
            name: 'extended',
            pdas: [
                pdaNode({
                    name: 'counter',
                    seeds: [
                        constantPdaSeedNode(stringTypeNode('utf8'), stringValueNode('counter')),
                        variablePdaSeedNode('authority', publicKeyTypeNode()),
                        constantPdaSeedNode(publicKeyTypeNode(), programIdValueNode()),
                    ],
                }),
            ],
            publicKey: '11111111111111111111111111111111',
            version: '1.0.0',
        });

    test('it renders an errors page with codes sorted ascending', () => {
        const files = renderMapToRecord(rootNode(extendedProgram()));
        const errors = files.get('errors.lua')!;
        expect(errors).toContain('M.BAD_THING = 6000');
        expect(errors).toContain('M.WORSE_THING = 6001');
        expect(errors.indexOf('M.BAD_THING')).toBeLessThan(errors.indexOf('M.WORSE_THING'));
        expect(errors).toContain('[6000] = "Bad thing happened."');
    });

    test('it renders PDA helpers with constant, variable and program id seeds', () => {
        const files = renderMapToRecord(rootNode(extendedProgram()));
        const account = files.get('accounts/counter.lua')!;
        expect(account).toContain("local _pda = require('shared.pda')");
        expect(account).toContain('function M.find_counter_address(authority)');
        expect(account).toContain('"counter"');
        expect(account).toContain('_programs.EXTENDED_PROGRAM_ID');
        // The omitted field discriminator becomes a constant.
        expect(account).toContain('M.DISCRIMINATOR = _borsh.encode(_borsh.u8, 9)');
        // The non-omitted default value is applied when the field is nil.
        expect(account).toContain('if fv == nil then fv = 1 end');
    });

    test('it renders data enums with variant constructors and aliases with codecs', () => {
        const files = renderMapToRecord(rootNode(extendedProgram()));
        const command = files.get('types/command.lua')!;
        expect(command).toContain('_borsh.enum({');
        expect(command).toContain("{ name = 'Ping' },");
        expect(command).toContain('M.PING');
        expect(command).toContain('function M.Move(');
        const alias = files.get('types/my_alias.lua')!;
        expect(alias).toContain('M.CODEC = _borsh.u64');
    });

    test('it renders struct defined types with default and omitted fields', () => {
        const files = renderMapToRecord(rootNode(extendedProgram()));
        const struct = files.get('types/my_struct.lua')!;
        expect(struct).toContain("_borsh.pubkey.write(v['authority'], out)");
        // Non-omitted default applied when nil; omitted field always encoded.
        expect(struct).toContain('if fv == nil then fv = 3 end');
        expect(struct).toContain('_borsh.u8.write(1, out)');
    });

    test('it warns about and suffixes conflicting account/argument names', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            const files = renderMapToRecord(rootNode(extendedProgram()));
            const instruction = files.get('instructions/conflicting.lua')!;
            // The conflicting argument is suffixed with Arg; 'either' signers
            // are rendered as non-signers.
            expect(instruction).toContain("args['amount_arg']");
            expect(instruction).toContain('is_signer = false');
        } finally {
            warn.mockRestore();
        }
    });
});

describe('utils', () => {
    test('luaStringLiteral escapes non-printable bytes with 3-digit decimal escapes', () => {
        expect(luaStringLiteral('abc')).toBe('"abc"');
        expect(luaStringLiteral(new Uint8Array([0x66, 0x06, 0x3d, 0x12]))).toBe('"f\\006=\\018"');
        expect(luaStringLiteral(new Uint8Array([0x22, 0x5c, 0x00]))).toBe('"\\"\\\\\\000"');
        // Escapes are padded so a following digit char is unambiguous.
        expect(luaStringLiteral(new Uint8Array([0x8f, 0x34]))).toBe('"\\1434"');
    });

    test('upperSnakeCase', () => {
        expect(upperSnakeCase('myAccount')).toBe('MY_ACCOUNT');
    });

    test('ImportMap renders sorted requires and skips self-imports', () => {
        const map = new ImportMap().add(['types.fee_tier', 'shared.borsh', 'programs']);
        expect(map.toString('', 'types.fee_tier')).toBe(
            "local _programs = require('programs')\nlocal _borsh = require('shared.borsh')",
        );
        expect(ImportMap.localName('accounts.foo')).toBe('_account_foo');
        expect(ImportMap.localName('instructions.foo')).toBe('_ix_foo');
    });
});
