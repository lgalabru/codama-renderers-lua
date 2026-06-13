import {
    arrayValueNode,
    booleanValueNode,
    bytesTypeNode,
    bytesValueNode,
    constantValueNode,
    enumValueNode,
    mapEntryValueNode,
    mapValueNode,
    noneValueNode,
    numberTypeNode,
    numberValueNode,
    publicKeyValueNode,
    setValueNode,
    someValueNode,
    stringTypeNode,
    stringValueNode,
    structFieldValueNode,
    structValueNode,
    tupleValueNode,
} from '@codama/nodes';
import { describe, expect, test } from 'vitest';

import { renderValueNode } from '../src';
import { getImportFromFactory } from '../src/utils';

const getImportFrom = getImportFromFactory({});
const renderOf = (node: Parameters<typeof renderValueNode>[0]) => renderValueNode(node, getImportFrom).render;

describe('renderValueNodeVisitor', () => {
    test('scalars', () => {
        expect(renderOf(numberValueNode(42))).toBe('42');
        expect(renderOf(booleanValueNode(true))).toBe('true');
        expect(renderOf(booleanValueNode(false))).toBe('false');
        expect(renderOf(stringValueNode('hello'))).toBe('"hello"');
        expect(renderOf(noneValueNode())).toBe('nil');
    });

    test('bytes values render as Lua byte-string literals', () => {
        expect(renderOf(bytesValueNode('base16', '66063d12'))).toBe('"f\\006=\\018"');
        expect(renderOf(bytesValueNode('utf8', 'abc'))).toBe('"abc"');
    });

    test('options unwrap to the plain value', () => {
        expect(renderOf(someValueNode(numberValueNode(7)))).toBe('7');
    });

    test('lists, sets, tuples, maps and structs', () => {
        expect(renderOf(arrayValueNode([numberValueNode(1), numberValueNode(2)]))).toBe('{ 1, 2 }');
        expect(renderOf(setValueNode([stringValueNode('a')]))).toBe('{ "a" }');
        expect(renderOf(tupleValueNode([numberValueNode(1), stringValueNode('x')]))).toBe('{ 1, "x" }');
        expect(renderOf(mapValueNode([mapEntryValueNode(stringValueNode('k'), numberValueNode(9))]))).toBe(
            '{ ["k"] = 9 }',
        );
        expect(renderOf(structValueNode([structFieldValueNode('myField', numberValueNode(3))]))).toBe(
            '{ my_field = 3 }',
        );
    });

    test('public keys require the shared.pubkey module', () => {
        const { imports, render } = renderValueNode(
            publicKeyValueNode('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr'),
            getImportFrom,
        );
        expect(render).toBe("_pubkey.from_base58('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr')");
        expect([...imports.imports]).toEqual(['shared.pubkey']);
    });

    test('enum values use constants for empty variants and constructors for payloads', () => {
        expect(renderOf(enumValueNode('nonceState', 'initialized'))).toBe('_type_nonce_state.INITIALIZED');
        expect(
            renderOf(enumValueNode('command', 'move', structValueNode([structFieldValueNode('x', numberValueNode(1))]))),
        ).toBe('_type_command.Move({ x = 1 })');
    });

    test('constant values', () => {
        // Bytes constants render as plain literals.
        expect(renderOf(constantValueNode(bytesTypeNode(), bytesValueNode('base16', '0102')))).toBe('"\\001\\002"');
        // String constants render as plain literals.
        expect(renderOf(constantValueNode(stringTypeNode('utf8'), stringValueNode('seed')))).toBe('"seed"');
        // Number constants encode through their borsh codec.
        expect(renderOf(constantValueNode(numberTypeNode('u32'), numberValueNode(2)))).toBe(
            '_borsh.encode(_borsh.u32, 2)',
        );
        expect(renderOf(constantValueNode(numberTypeNode('shortU16'), numberValueNode(3)))).toBe(
            '_borsh.encode(_borsh.shortu16, 3)',
        );
        // Anything else is unsupported.
        expect(() => renderOf(constantValueNode(numberTypeNode('u32'), stringValueNode('nope')))).toThrow(
            'Unsupported constant value type.',
        );
    });
});
