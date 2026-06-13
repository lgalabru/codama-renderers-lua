import { CODAMA_ERROR__RENDERERS__UNSUPPORTED_NODE, CodamaError } from '@codama/errors';
import {
    CountNode,
    fixedCountNode,
    isNode,
    isScalarEnum,
    NumberTypeNode,
    pascalCase,
    prefixedCountNode,
    REGISTERED_TYPE_NODE_KINDS,
    remainderCountNode,
    resolveNestedTypeNode,
    snakeCase,
} from '@codama/nodes';
import { extendVisitor, mergeVisitor, pipe, visit } from '@codama/visitors-core';

import { ImportMap } from './ImportMap';
import { GetImportFromFunction } from './utils';

export type TypeManifest = {
    /** Lua expression evaluating to a borsh codec for this type. */
    codec: string;
    /** Human readable type used in doc comments. */
    docType: string;
    imports: ImportMap;
};

// Map Codama number formats to runtime codecs in `shared/borsh.lua`.
const NUMBER_FORMAT_MAP: Record<string, string> = {
    f32: 'f32',
    f64: 'f64',
    i128: 'i128',
    i16: 'i16',
    i32: 'i32',
    i64: 'i64',
    i8: 'i8',
    shortU16: 'shortu16',
    u128: 'u128',
    u16: 'u16',
    u32: 'u32',
    u64: 'u64',
    u8: 'u8',
};

export function getTypeManifestVisitor(options: { getImportFrom: GetImportFromFunction }) {
    const { getImportFrom } = options;
    let parentSize: NumberTypeNode | number | null = null;

    const borsh = (expr: string, docType: string): TypeManifest => ({
        codec: `_borsh.${expr}`,
        docType,
        imports: new ImportMap().add('shared.borsh'),
    });

    const numberCodec = (numberType: NumberTypeNode): TypeManifest => {
        if (numberType.endian !== 'le') {
            throw new Error('Number endianness not supported by Borsh');
        }
        const codecName = NUMBER_FORMAT_MAP[numberType.format];
        if (!codecName) {
            throw new Error(`Number format not supported: ${numberType.format}`);
        }
        return borsh(codecName, numberType.format);
    };

    return pipe(
        mergeVisitor(
            (): TypeManifest => ({ codec: '', docType: '', imports: new ImportMap() }),
            (_, values) => ({
                ...mergeManifests(values),
                codec: values.map(v => v.codec).join('\n'),
                docType: values.map(v => v.docType).join('\n'),
            }),
            { keys: [...REGISTERED_TYPE_NODE_KINDS, 'definedTypeLinkNode', 'definedTypeNode', 'accountNode'] },
        ),
        v =>
            extendVisitor(v, {
                visitAccount(account, { self }) {
                    return visit(account.data, self);
                },

                visitArrayType(arrayType, { self }) {
                    const childManifest = visit(arrayType.item, self);

                    if (isNode(arrayType.count, 'fixedCountNode')) {
                        return {
                            ...childManifest,
                            codec: `_borsh.array(${childManifest.codec}, ${arrayType.count.value})`,
                            docType: `[${arrayType.count.value}]${childManifest.docType}`,
                        };
                    }

                    if (isNode(arrayType.count, 'prefixedCountNode')) {
                        const prefixManifest = numberCodec(resolveNestedTypeNode(arrayType.count.prefix));
                        return {
                            ...mergeManifests([childManifest, prefixManifest]),
                            codec: `_borsh.array_prefixed(${childManifest.codec}, ${prefixManifest.codec})`,
                            docType: `[]${childManifest.docType}`,
                        };
                    }

                    // Remainder count.
                    return {
                        ...childManifest,
                        codec: `_borsh.array_remainder(${childManifest.codec})`,
                        docType: `[]${childManifest.docType}`,
                    };
                },

                visitBooleanType(booleanType) {
                    const resolvedSize = resolveNestedTypeNode(booleanType.size);
                    if (resolvedSize.format === 'u8' && resolvedSize.endian === 'le') {
                        return borsh('bool', 'bool');
                    }
                    throw new Error('Bool size not supported by Borsh');
                },

                visitBytesType() {
                    let arraySize: CountNode = remainderCountNode();
                    if (typeof parentSize === 'number') {
                        arraySize = fixedCountNode(parentSize);
                    } else if (parentSize && typeof parentSize === 'object') {
                        arraySize = prefixedCountNode(parentSize);
                    }
                    if (isNode(arraySize, 'fixedCountNode')) {
                        return borsh(`bytes_fixed(${arraySize.value})`, `bytes[${arraySize.value}]`);
                    }
                    if (isNode(arraySize, 'prefixedCountNode')) {
                        const prefixManifest = numberCodec(resolveNestedTypeNode(arraySize.prefix));
                        return { ...prefixManifest, codec: `_borsh.bytes_prefixed(${prefixManifest.codec})`, docType: 'bytes' };
                    }
                    // Remainder bytes: raw byte string until the end of the data.
                    return borsh('bytes_remainder', 'bytes');
                },

                visitDefinedType(definedType, { self }) {
                    return visit(definedType.type, self);
                },

                visitDefinedTypeLink(node) {
                    const importFrom = getImportFrom(node);
                    const localName = ImportMap.localName(importFrom);
                    return {
                        codec: `${localName}.CODEC`,
                        docType: pascalCase(node.name),
                        imports: new ImportMap().add(importFrom),
                    };
                },

                visitEnumEmptyVariantType(enumEmptyVariantType) {
                    return {
                        codec: `{ name = '${pascalCase(enumEmptyVariantType.name)}' }`,
                        docType: pascalCase(enumEmptyVariantType.name),
                        imports: new ImportMap(),
                    };
                },

                visitEnumStructVariantType(enumStructVariantType, { self }) {
                    const name = pascalCase(enumStructVariantType.name);
                    const typeManifest = visit(enumStructVariantType.struct, self);
                    return {
                        ...typeManifest,
                        codec: `{ name = '${name}', codec = ${typeManifest.codec} }`,
                        docType: name,
                    };
                },

                visitEnumTupleVariantType(enumTupleVariantType, { self }) {
                    const name = pascalCase(enumTupleVariantType.name);
                    const childManifest = visit(enumTupleVariantType.tuple, self);
                    return {
                        ...childManifest,
                        codec: `{ name = '${name}', codec = ${childManifest.codec} }`,
                        docType: name,
                    };
                },

                visitEnumType(enumType, { self }) {
                    const sizeManifest = numberCodec(resolveNestedTypeNode(enumType.size));

                    // Scalar enum: integer constants, encoded as the enum size number.
                    if (isScalarEnum(enumType)) {
                        return {
                            ...sizeManifest,
                            docType: `enum(${enumType.variants.map(v => pascalCase(v.name)).join(' | ')})`,
                        };
                    }

                    // Data enum: tagged variants.
                    const variants = enumType.variants.map(variant => visit(variant, self));
                    const mergedManifest = mergeManifests([...variants, sizeManifest]);
                    const variantList = variants.map(v => `    ${v.codec},`).join('\n');
                    return {
                        ...mergedManifest,
                        codec: `_borsh.enum({\n${variantList}\n}, ${sizeManifest.codec})`,
                        docType: `enum(${enumType.variants.map(v => pascalCase(v.name)).join(' | ')})`,
                    };
                },

                visitFixedSizeType(fixedSizeType, { self }) {
                    parentSize = fixedSizeType.size;
                    const manifest = visit(fixedSizeType.type, self);
                    parentSize = null;
                    return manifest;
                },

                visitMapType(mapType, { self }) {
                    const key = visit(mapType.key, self);
                    const value = visit(mapType.value, self);
                    const mergedManifest = mergeManifests([key, value]);
                    return {
                        ...mergedManifest,
                        codec: `_borsh.map(${key.codec}, ${value.codec})`,
                        docType: `map<${key.docType}, ${value.docType}>`,
                    };
                },

                visitNumberType(numberType) {
                    return numberCodec(numberType);
                },

                visitOptionType(optionType, { self }) {
                    const childManifest = visit(optionType.item, self);
                    return {
                        ...childManifest,
                        codec: `_borsh.option(${childManifest.codec})`,
                        docType: `option<${childManifest.docType}>`,
                    };
                },

                visitPublicKeyType() {
                    return borsh('pubkey', 'Pubkey');
                },

                visitRemainderOptionType(node) {
                    throw new CodamaError(CODAMA_ERROR__RENDERERS__UNSUPPORTED_NODE, { kind: node.kind, node });
                },

                visitSetType(setType, { self }) {
                    const childManifest = visit(setType.item, self);
                    return {
                        ...childManifest,
                        codec: `_borsh.array_prefixed(${childManifest.codec}, _borsh.u32)`,
                        docType: `set<${childManifest.docType}>`,
                    };
                },

                visitSizePrefixType(sizePrefixType, { self }) {
                    parentSize = resolveNestedTypeNode(sizePrefixType.prefix);
                    const manifest = visit(sizePrefixType.type, self);
                    parentSize = null;
                    return manifest;
                },

                visitStringType() {
                    if (!parentSize) {
                        return borsh('string_remainder', 'string');
                    }
                    if (typeof parentSize === 'number') {
                        return borsh(`string_fixed(${parentSize})`, `string[${parentSize}]`);
                    }
                    const prefixManifest = numberCodec(parentSize);
                    return {
                        ...prefixManifest,
                        codec: `_borsh.string_prefixed(${prefixManifest.codec})`,
                        docType: 'string',
                    };
                },

                visitStructFieldType(structFieldType, { self }) {
                    const fieldManifest = visit(structFieldType.type, self);
                    const fieldName = snakeCase(structFieldType.name);
                    return {
                        ...fieldManifest,
                        codec: `{ '${fieldName}', ${fieldManifest.codec} }`,
                        docType: `${fieldName}: ${fieldManifest.docType}`,
                    };
                },

                visitStructType(structType, { self }) {
                    const fields = structType.fields.map(field => visit(field, self));
                    const mergedManifest = mergeManifests(fields);
                    const fieldList = fields.map(f => `${f.codec},`).join(' ');
                    return {
                        ...mergedManifest,
                        codec: `_borsh.struct({ ${fieldList} })`,
                        docType: `{ ${fields.map(f => f.docType).join(', ')} }`,
                        imports: mergedManifest.imports.add('shared.borsh'),
                    };
                },

                visitTupleType(tupleType, { self }) {
                    const items = tupleType.items.map(item => visit(item, self));
                    const mergedManifest = mergeManifests(items);
                    return {
                        ...mergedManifest,
                        codec: `_borsh.tuple({ ${items.map(i => i.codec).join(', ')} })`,
                        docType: `(${items.map(i => i.docType).join(', ')})`,
                        imports: mergedManifest.imports.add('shared.borsh'),
                    };
                },

                visitZeroableOptionType(node) {
                    throw new CodamaError(CODAMA_ERROR__RENDERERS__UNSUPPORTED_NODE, { kind: node.kind, node });
                },
            }),
    );
}

function mergeManifests(manifests: TypeManifest[]): Pick<TypeManifest, 'imports'> {
    return {
        imports: new ImportMap().mergeWith(...manifests.map(td => td.imports)),
    };
}
