import {
    isNode,
    pascalCase,
    RegisteredValueNode,
    snakeCase,
    ValueNode,
} from '@codama/nodes';
import { visit, Visitor } from '@codama/visitors-core';

import { ImportMap } from './ImportMap';
import { getBytesFromBytesValueNode, GetImportFromFunction, luaStringLiteral, upperSnakeCase } from './utils';

export function renderValueNode(
    value: ValueNode,
    getImportFrom: GetImportFromFunction,
): {
    imports: ImportMap;
    render: string;
} {
    return visit(value, renderValueNodeVisitor(getImportFrom));
}

export function renderValueNodeVisitor(getImportFrom: GetImportFromFunction): Visitor<
    {
        imports: ImportMap;
        render: string;
    },
    RegisteredValueNode['kind']
> {
    return {
        visitArrayValue(node) {
            const list = node.items.map(v => visit(v, this));
            return {
                imports: new ImportMap().mergeWith(...list.map(c => c.imports)),
                render: `{ ${list.map(c => c.render).join(', ')} }`,
            };
        },
        visitBooleanValue(node) {
            return {
                imports: new ImportMap(),
                render: node.boolean ? 'true' : 'false',
            };
        },
        visitBytesValue(node) {
            const bytes = getBytesFromBytesValueNode(node);
            return {
                imports: new ImportMap(),
                render: luaStringLiteral(bytes),
            };
        },
        visitConstantValue(node) {
            // Constant values are rendered as raw Lua byte strings.
            if (isNode(node.value, 'bytesValueNode')) {
                return visit(node.value, this);
            }
            if (isNode(node.type, 'stringTypeNode') && isNode(node.value, 'stringValueNode')) {
                return {
                    imports: new ImportMap(),
                    render: luaStringLiteral(node.value.string),
                };
            }
            if (isNode(node.type, 'numberTypeNode') && isNode(node.value, 'numberValueNode')) {
                const valueManifest = visit(node.value, this);
                const codecName = node.type.format === 'shortU16' ? 'shortu16' : node.type.format;
                return {
                    imports: valueManifest.imports.add('shared.borsh'),
                    render: `_borsh.encode(_borsh.${codecName}, ${valueManifest.render})`,
                };
            }
            throw new Error('Unsupported constant value type.');
        },
        visitEnumValue(node) {
            const importFrom = getImportFrom(node.enum);
            const imports = new ImportMap().add(importFrom);
            const localName = ImportMap.localName(importFrom);
            // Scalar enum variants and empty data enum variants are exposed as
            // `<Type>.<UPPER_SNAKE_VARIANT>` constants; data enum variants with
            // a payload use the `<Type>.<PascalVariant>(...)` constructor.
            if (!node.value) {
                return { imports, render: `${localName}.${upperSnakeCase(node.variant)}` };
            }
            const enumValue = visit(node.value, this);
            return {
                imports: imports.mergeWith(enumValue.imports),
                render: `${localName}.${pascalCase(node.variant)}(${enumValue.render})`,
            };
        },
        visitMapEntryValue(node) {
            const mapKey = visit(node.key, this);
            const mapValue = visit(node.value, this);
            return {
                imports: mapKey.imports.mergeWith(mapValue.imports),
                render: `[${mapKey.render}] = ${mapValue.render}`,
            };
        },
        visitMapValue(node) {
            const map = node.entries.map(entry => visit(entry, this));
            return {
                imports: new ImportMap().mergeWith(...map.map(c => c.imports)),
                render: `{ ${map.map(c => c.render).join(', ')} }`,
            };
        },
        visitNoneValue() {
            return {
                imports: new ImportMap(),
                render: 'nil',
            };
        },
        visitNumberValue(node) {
            return {
                imports: new ImportMap(),
                render: node.number.toString(),
            };
        },
        visitPublicKeyValue(node) {
            return {
                imports: new ImportMap().add('shared.pubkey'),
                render: `_pubkey.from_base58('${node.publicKey}')`,
            };
        },
        visitSetValue(node) {
            const set = node.items.map(v => visit(v, this));
            return {
                imports: new ImportMap().mergeWith(...set.map(c => c.imports)),
                render: `{ ${set.map(c => c.render).join(', ')} }`,
            };
        },
        visitSomeValue(node) {
            // Options are represented as `nil` (none) or the plain value (some).
            return visit(node.value, this);
        },
        visitStringValue(node) {
            return {
                imports: new ImportMap(),
                render: luaStringLiteral(node.string),
            };
        },
        visitStructFieldValue(node) {
            const structValue = visit(node.value, this);
            return {
                imports: structValue.imports,
                render: `${snakeCase(node.name)} = ${structValue.render}`,
            };
        },
        visitStructValue(node) {
            const struct = node.fields.map(field => visit(field, this));
            return {
                imports: new ImportMap().mergeWith(...struct.map(c => c.imports)),
                render: `{ ${struct.map(c => c.render).join(', ')} }`,
            };
        },
        visitTupleValue(node) {
            const tuple = node.items.map(v => visit(v, this));
            return {
                imports: new ImportMap().mergeWith(...tuple.map(c => c.imports)),
                render: `{ ${tuple.map(c => c.render).join(', ')} }`,
            };
        },
    };
}
