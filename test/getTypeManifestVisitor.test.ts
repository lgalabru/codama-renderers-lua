import {
    accountNode,
    arrayTypeNode,
    booleanTypeNode,
    bytesTypeNode,
    definedTypeLinkNode,
    definedTypeNode,
    enumEmptyVariantTypeNode,
    enumStructVariantTypeNode,
    enumTupleVariantTypeNode,
    enumTypeNode,
    fixedCountNode,
    fixedSizeTypeNode,
    mapTypeNode,
    numberTypeNode,
    optionTypeNode,
    prefixedCountNode,
    publicKeyTypeNode,
    remainderCountNode,
    remainderOptionTypeNode,
    setTypeNode,
    sizePrefixTypeNode,
    stringTypeNode,
    structFieldTypeNode,
    structTypeNode,
    tupleTypeNode,
    zeroableOptionTypeNode,
} from '@codama/nodes';
import { visit } from '@codama/visitors-core';
import { describe, expect, test } from 'vitest';

import { getTypeManifestVisitor } from '../src';
import { getImportFromFactory } from '../src/utils';

const visitor = () => getTypeManifestVisitor({ getImportFrom: getImportFromFactory({}) });

const codecOf = (node: Parameters<typeof visit>[0]) => visit(node, visitor()).codec;
const manifestOf = (node: Parameters<typeof visit>[0]) => visit(node, visitor());

describe('getTypeManifestVisitor', () => {
    test('it maps every supported number format to a borsh codec', () => {
        const formats = ['u8', 'u16', 'u32', 'u64', 'u128', 'i8', 'i16', 'i32', 'i64', 'i128', 'f32', 'f64'] as const;
        for (const format of formats) {
            expect(codecOf(numberTypeNode(format))).toBe(`_borsh.${format}`);
        }
        expect(codecOf(numberTypeNode('shortU16'))).toBe('_borsh.shortu16');
    });

    test('it rejects big-endian numbers', () => {
        expect(() => codecOf(numberTypeNode('u32', 'be'))).toThrow('Number endianness not supported by Borsh');
    });

    test('it rejects unknown number formats', () => {
        expect(() => codecOf(numberTypeNode('u256' as never))).toThrow('Number format not supported: u256');
    });

    test('booleans must be u8-sized', () => {
        expect(codecOf(booleanTypeNode())).toBe('_borsh.bool');
        expect(() => codecOf(booleanTypeNode(numberTypeNode('u16')))).toThrow('Bool size not supported by Borsh');
    });

    test('arrays support fixed, prefixed and remainder counts', () => {
        expect(codecOf(arrayTypeNode(numberTypeNode('u8'), fixedCountNode(4)))).toBe('_borsh.array(_borsh.u8, 4)');
        expect(codecOf(arrayTypeNode(numberTypeNode('u8'), prefixedCountNode(numberTypeNode('u32'))))).toBe(
            '_borsh.array_prefixed(_borsh.u8, _borsh.u32)',
        );
        expect(codecOf(arrayTypeNode(numberTypeNode('u8'), remainderCountNode()))).toBe(
            '_borsh.array_remainder(_borsh.u8)',
        );
    });

    test('bytes support remainder, fixed and prefixed sizes', () => {
        expect(codecOf(bytesTypeNode())).toBe('_borsh.bytes_remainder');
        expect(codecOf(fixedSizeTypeNode(bytesTypeNode(), 8))).toBe('_borsh.bytes_fixed(8)');
        expect(codecOf(sizePrefixTypeNode(bytesTypeNode(), numberTypeNode('u32')))).toBe(
            '_borsh.bytes_prefixed(_borsh.u32)',
        );
    });

    test('strings support remainder, fixed and prefixed sizes', () => {
        expect(codecOf(stringTypeNode('utf8'))).toBe('_borsh.string_remainder');
        expect(codecOf(fixedSizeTypeNode(stringTypeNode('utf8'), 5))).toBe('_borsh.string_fixed(5)');
        expect(codecOf(sizePrefixTypeNode(stringTypeNode('utf8'), numberTypeNode('u32')))).toBe(
            '_borsh.string_prefixed(_borsh.u32)',
        );
    });

    test('options, maps, sets, tuples and pubkeys', () => {
        expect(codecOf(optionTypeNode(numberTypeNode('u64')))).toBe('_borsh.option(_borsh.u64)');
        expect(codecOf(mapTypeNode(stringTypeNode('utf8'), numberTypeNode('u8')))).toBe(
            '_borsh.map(_borsh.string_remainder, _borsh.u8)',
        );
        expect(codecOf(setTypeNode(numberTypeNode('u8')))).toBe('_borsh.array_prefixed(_borsh.u8, _borsh.u32)');
        expect(codecOf(tupleTypeNode([numberTypeNode('u8'), numberTypeNode('u64')]))).toBe(
            '_borsh.tuple({ _borsh.u8, _borsh.u64 })',
        );
        expect(codecOf(publicKeyTypeNode())).toBe('_borsh.pubkey');
    });

    test('structs render field name/codec pairs', () => {
        const node = structTypeNode([
            structFieldTypeNode({ name: 'myField', type: numberTypeNode('u8') }),
            structFieldTypeNode({ name: 'other', type: publicKeyTypeNode() }),
        ]);
        expect(codecOf(node)).toBe("_borsh.struct({ { 'my_field', _borsh.u8 }, { 'other', _borsh.pubkey }, })");
    });

    test('scalar enums encode as their size number', () => {
        const node = enumTypeNode([enumEmptyVariantTypeNode('one'), enumEmptyVariantTypeNode('two')], {
            size: numberTypeNode('u32'),
        });
        const manifest = manifestOf(node);
        expect(manifest.codec).toBe('_borsh.u32');
        expect(manifest.docType).toBe('enum(One | Two)');
    });

    test('data enums render tagged variant lists', () => {
        const node = enumTypeNode([
            enumEmptyVariantTypeNode('ping'),
            enumStructVariantTypeNode(
                'move',
                structTypeNode([structFieldTypeNode({ name: 'x', type: numberTypeNode('i32') })]),
            ),
            enumTupleVariantTypeNode('write', tupleTypeNode([fixedSizeTypeNode(stringTypeNode('utf8'), 4)])),
        ]);
        const manifest = manifestOf(node);
        expect(manifest.codec).toContain("_borsh.enum({\n    { name = 'Ping' },");
        expect(manifest.codec).toContain("{ name = 'Move', codec = _borsh.struct({ { 'x', _borsh.i32 }, }) },");
        expect(manifest.codec).toContain("{ name = 'Write', codec = _borsh.tuple({ _borsh.string_fixed(4) }) },");
        expect(manifest.codec).toContain('}, _borsh.u8)');
    });

    test('defined types, defined type links and accounts', () => {
        const defined = definedTypeNode({ name: 'myType', type: numberTypeNode('u8') });
        expect(codecOf(defined)).toBe('_borsh.u8');

        const link = manifestOf(definedTypeLinkNode('feeTier'));
        expect(link.codec).toBe('_type_fee_tier.CODEC');
        expect(link.docType).toBe('FeeTier');
        expect([...link.imports.imports]).toEqual(['types.fee_tier']);

        const account = accountNode({
            data: structTypeNode([structFieldTypeNode({ name: 'count', type: numberTypeNode('u64') })]),
            name: 'counter',
        });
        expect(codecOf(account)).toBe("_borsh.struct({ { 'count', _borsh.u64 }, })");
    });

    test('unsupported option wrappers throw', () => {
        expect(() => codecOf(remainderOptionTypeNode(numberTypeNode('u8')))).toThrow();
        expect(() => codecOf(zeroableOptionTypeNode(numberTypeNode('u8')))).toThrow();
    });
});
