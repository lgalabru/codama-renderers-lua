import {
    ConstantDiscriminatorNode,
    DiscriminatorNode,
    FieldDiscriminatorNode,
    InstructionArgumentNode,
    isNode,
    isNodeFilter,
    StructFieldTypeNode,
    TypeNode,
    VALUE_NODES,
    ValueNode,
} from '@codama/nodes';
import { visit } from '@codama/visitors-core';

import { getTypeManifestVisitor } from '../getTypeManifestVisitor';
import { ImportMap } from '../ImportMap';
import { renderValueNode } from '../renderValueNodeVisitor';
import { GetImportFromFunction } from './linkOverrides';
import { upperSnakeCase } from './render';

type Fragment = { imports: ImportMap; render: string };

function mergeFragments(fragments: Fragment[], merge: (parts: string[]) => string): Fragment {
    const imports = fragments.reduce((acc, frag) => acc.mergeWith(frag.imports), new ImportMap());
    const render = merge(fragments.map(frag => frag.render));
    return { imports, render };
}

/**
 * Renders `M.<NAME> = <byte string expression>` constants for the
 * discriminators of an account or instruction.
 */
export function getDiscriminatorConstants(scope: {
    discriminatorNodes: DiscriminatorNode[];
    fields: InstructionArgumentNode[] | StructFieldTypeNode[];
    getImportFrom: GetImportFromFunction;
    typeManifestVisitor: ReturnType<typeof getTypeManifestVisitor>;
}): Fragment {
    const fragments = scope.discriminatorNodes
        .map(node => getDiscriminatorConstant(node, scope))
        .filter(Boolean) as Fragment[];

    return mergeFragments(fragments, r => r.join('\n'));
}

function getDiscriminatorConstant(
    discriminatorNode: DiscriminatorNode,
    scope: {
        discriminatorNodes: DiscriminatorNode[];
        fields: InstructionArgumentNode[] | StructFieldTypeNode[];
        getImportFrom: GetImportFromFunction;
        typeManifestVisitor: ReturnType<typeof getTypeManifestVisitor>;
    },
) {
    switch (discriminatorNode.kind) {
        case 'constantDiscriminatorNode':
            return getConstantDiscriminatorConstant(discriminatorNode, scope);
        case 'fieldDiscriminatorNode':
            return getFieldDiscriminatorConstant(discriminatorNode, scope);
        default:
            return null;
    }
}

function getConstantDiscriminatorConstant(
    discriminatorNode: ConstantDiscriminatorNode,
    scope: {
        discriminatorNodes: DiscriminatorNode[];
        getImportFrom: GetImportFromFunction;
        typeManifestVisitor: ReturnType<typeof getTypeManifestVisitor>;
    },
): Fragment {
    const { discriminatorNodes, getImportFrom, typeManifestVisitor } = scope;

    const index = discriminatorNodes.filter(isNodeFilter('constantDiscriminatorNode')).indexOf(discriminatorNode);
    const suffix = index <= 0 ? '' : `_${index + 1}`;
    const name = `DISCRIMINATOR${suffix}`;

    return getConstant(name, discriminatorNode.constant.type, discriminatorNode.constant.value, {
        getImportFrom,
        typeManifestVisitor,
    });
}

function getFieldDiscriminatorConstant(
    discriminatorNode: FieldDiscriminatorNode,
    scope: {
        fields: InstructionArgumentNode[] | StructFieldTypeNode[];
        getImportFrom: GetImportFromFunction;
        typeManifestVisitor: ReturnType<typeof getTypeManifestVisitor>;
    },
): Fragment | null {
    const { fields, getImportFrom, typeManifestVisitor } = scope;

    const field = fields.find(f => f.name === discriminatorNode.name);
    if (!field || !field.defaultValue || !isNode(field.defaultValue, VALUE_NODES)) {
        return null;
    }

    const name = upperSnakeCase(discriminatorNode.name);
    return getConstant(name, field.type, field.defaultValue, { getImportFrom, typeManifestVisitor });
}

/**
 * Renders a value as a Lua byte-string expression given its type.
 * Bytes and string values render as plain Lua string literals; anything else
 * is encoded through the type's borsh codec.
 */
export function renderConstantBytes(
    type: TypeNode,
    value: ValueNode,
    scope: {
        getImportFrom: GetImportFromFunction;
        typeManifestVisitor: ReturnType<typeof getTypeManifestVisitor>;
    },
): Fragment {
    const valueManifest = renderValueNode(value, scope.getImportFrom);

    // Byte/string values are already rendered as Lua string literals.
    if (isNode(value, ['bytesValueNode', 'stringValueNode'])) {
        return valueManifest;
    }

    const typeManifest = visit(type, scope.typeManifestVisitor);
    return {
        imports: valueManifest.imports.mergeWith(typeManifest.imports).add('shared.borsh'),
        render: `_borsh.encode(${typeManifest.codec}, ${valueManifest.render})`,
    };
}

function getConstant(
    name: string,
    type: TypeNode,
    value: ValueNode,
    scope: {
        getImportFrom: GetImportFromFunction;
        typeManifestVisitor: ReturnType<typeof getTypeManifestVisitor>;
    },
): Fragment {
    const bytes = renderConstantBytes(type, value, scope);
    return {
        imports: bytes.imports,
        render: `M.${name} = ${bytes.render}`,
    };
}
