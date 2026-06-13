import { logWarn } from '@codama/errors';
import {
    getAllAccounts,
    getAllDefinedTypes,
    getAllInstructionsWithSubs,
    getAllPrograms,
    InstructionNode,
    isDataEnum,
    isNode,
    isScalarEnum,
    pascalCase,
    ProgramNode,
    resolveNestedTypeNode,
    snakeCase,
    VALUE_NODES,
} from '@codama/nodes';
import { addToRenderMap, createRenderMap, mergeRenderMaps } from '@codama/renderers-core';
import {
    extendVisitor,
    LinkableDictionary,
    NodeStack,
    pipe,
    recordLinkablesOnFirstVisitVisitor,
    recordNodeStackVisitor,
    staticVisitor,
    visit,
} from '@codama/visitors-core';

import { getTypeManifestVisitor } from './getTypeManifestVisitor';
import { ImportMap } from './ImportMap';
import { renderValueNode } from './renderValueNodeVisitor';
import {
    getDiscriminatorConstants,
    getImportFromFactory,
    LinkOverrides,
    luaStringLiteral,
    render,
    renderConstantBytes,
    upperSnakeCase,
} from './utils';

export type GetRenderMapOptions = {
    linkOverrides?: LinkOverrides;
    /**
     * Lua module prefix baked into every generated `require(...)` call.
     * Leave empty (default) when the generated directory itself is on
     * `package.path`. Set it to e.g. `myclient` when the *parent* of the
     * generated directory `myclient/` is on `package.path`.
     */
    modulePrefix?: string;
    renderParentInstructions?: boolean;
};

type RenderedSeed =
    | { kind: 'constant'; bytesExpr: string }
    | { kind: 'programId' }
    | { docType: string; codec: string; kind: 'variable'; name: string };

export function getRenderMapVisitor(options: GetRenderMapOptions = {}) {
    const linkables = new LinkableDictionary();
    const stack = new NodeStack();
    let program: ProgramNode | null = null;

    const renderParentInstructions = options.renderParentInstructions ?? false;
    const modulePrefix = options.modulePrefix ? `${options.modulePrefix}.` : '';
    const getImportFrom = getImportFromFactory(options.linkOverrides ?? {});
    const typeManifestVisitor = getTypeManifestVisitor({ getImportFrom });

    const programIdExpr = (p: ProgramNode | null): string =>
        `_programs.${upperSnakeCase(p?.name ?? 'program')}_PROGRAM_ID`;

    return pipe(
        staticVisitor(() => createRenderMap(), {
            keys: ['rootNode', 'programNode', 'instructionNode', 'accountNode', 'definedTypeNode'],
        }),
        v =>
            extendVisitor(v, {
                visitAccount(node) {
                    const imports = new ImportMap();
                    const selfModule = `accounts.${snakeCase(node.name)}`;

                    // Discriminator constants.
                    const dataFields = resolveNestedTypeNode(node.data).fields;
                    const discriminatorConstants = getDiscriminatorConstants({
                        discriminatorNodes: node.discriminators ?? [],
                        fields: dataFields,
                        getImportFrom,
                        typeManifestVisitor,
                    });
                    imports.mergeWith(discriminatorConstants.imports);

                    // Fields.
                    const fields = dataFields.map(field => {
                        const manifest = visit(field.type, typeManifestVisitor);
                        imports.mergeWith(manifest.imports);
                        const hasDefaultValue = !!field.defaultValue && isNode(field.defaultValue, VALUE_NODES);
                        let defaultValue: string | null = null;
                        if (hasDefaultValue) {
                            const valueManifest = renderValueNode(field.defaultValue!, getImportFrom);
                            imports.mergeWith(valueManifest.imports);
                            defaultValue = valueManifest.render;
                        }
                        return {
                            codec: manifest.codec,
                            defaultValue: hasDefaultValue && field.defaultValueStrategy !== 'omitted' ? defaultValue : null,
                            docType: manifest.docType,
                            docs: field.docs ?? [],
                            name: snakeCase(field.name),
                            omittedValue: hasDefaultValue && field.defaultValueStrategy === 'omitted' ? defaultValue : null,
                        };
                    });

                    // PDA seeds.
                    const pda = node.pda ? linkables.get([...stack.getPath(), node.pda]) : undefined;
                    const pdaSeeds = pda?.seeds ?? [];
                    const seeds: RenderedSeed[] = pdaSeeds.map(seed => {
                        if (isNode(seed, 'variablePdaSeedNode')) {
                            const seedManifest = visit(seed.type, typeManifestVisitor);
                            imports.mergeWith(seedManifest.imports);
                            return {
                                codec: seedManifest.codec,
                                docType: seedManifest.docType,
                                kind: 'variable' as const,
                                name: snakeCase(seed.name),
                            };
                        }
                        if (isNode(seed.value, 'programIdValueNode')) {
                            return { kind: 'programId' as const };
                        }
                        const bytes = renderConstantBytes(seed.type, seed.value, { getImportFrom, typeManifestVisitor });
                        imports.mergeWith(bytes.imports);
                        return { bytesExpr: bytes.render, kind: 'constant' as const };
                    });
                    if (pda) {
                        imports.add('shared.pda').add('programs');
                    }
                    const variableSeeds = seeds.filter(s => s.kind === 'variable');

                    return createRenderMap(`accounts/${snakeCase(node.name)}.lua`, {
                        content: render('accountsPage.njk', {
                            account: node,
                            discriminatorConstants: discriminatorConstants.render,
                            fields,
                            hasDefaultFields: fields.some(f => f.defaultValue !== null),
                            hasFields: fields.length > 0,
                            hasInputFields: fields.some(f => f.omittedValue === null),
                            imports: imports.toString(modulePrefix, selfModule),
                            pda,
                            programIdExpr: programIdExpr(program),
                            seeds,
                            variableSeeds,
                        }),
                    });
                },

                visitDefinedType(node) {
                    const imports = new ImportMap();
                    const selfModule = `types.${snakeCase(node.name)}`;

                    let kind: 'alias' | 'dataEnum' | 'scalarEnum' | 'struct';
                    let fields: { defaultValue: string | null; omittedValue: string | null }[] = [];
                    let variants: object[] = [];
                    let codec = '';

                    if (isNode(node.type, 'structTypeNode')) {
                        kind = 'struct';
                        fields = node.type.fields.map(field => {
                            const manifest = visit(field.type, typeManifestVisitor);
                            imports.mergeWith(manifest.imports);
                            const hasDefaultValue = !!field.defaultValue && isNode(field.defaultValue, VALUE_NODES);
                            let defaultValue: string | null = null;
                            if (hasDefaultValue) {
                                const valueManifest = renderValueNode(field.defaultValue!, getImportFrom);
                                imports.mergeWith(valueManifest.imports);
                                defaultValue = valueManifest.render;
                            }
                            return {
                                codec: manifest.codec,
                                defaultValue:
                                    hasDefaultValue && field.defaultValueStrategy !== 'omitted' ? defaultValue : null,
                                docType: manifest.docType,
                                docs: field.docs ?? [],
                                name: snakeCase(field.name),
                                omittedValue:
                                    hasDefaultValue && field.defaultValueStrategy === 'omitted' ? defaultValue : null,
                            };
                        });
                    } else if (isNode(node.type, 'enumTypeNode') && isScalarEnum(node.type)) {
                        kind = 'scalarEnum';
                        const manifest = visit(node, typeManifestVisitor);
                        imports.mergeWith(manifest.imports);
                        codec = manifest.codec;
                        variants = node.type.variants.map((variant, index) => ({
                            constName: upperSnakeCase(variant.name),
                            index,
                        }));
                    } else if (isNode(node.type, 'enumTypeNode') && isDataEnum(node.type)) {
                        kind = 'dataEnum';
                        const manifest = visit(node, typeManifestVisitor);
                        imports.mergeWith(manifest.imports);
                        codec = manifest.codec;
                        variants = node.type.variants.map((variant, index) => ({
                            constName: upperSnakeCase(variant.name),
                            index,
                            isEmpty: isNode(variant, 'enumEmptyVariantTypeNode'),
                            pascalName: pascalCase(variant.name),
                        }));
                    } else {
                        kind = 'alias';
                        const manifest = visit(node, typeManifestVisitor);
                        imports.mergeWith(manifest.imports);
                        codec = manifest.codec;
                    }

                    return createRenderMap(`types/${snakeCase(node.name)}.lua`, {
                        content: render('definedTypesPage.njk', {
                            codec,
                            definedType: node,
                            fields,
                            hasDefaultFields: fields.some(f => f.defaultValue !== null),
                            hasFields: fields.length > 0,
                            hasInputFields: fields.some(f => f.omittedValue === null),
                            imports: imports.toString(modulePrefix, selfModule),
                            kind,
                            variants,
                        }),
                    });
                },

                visitInstruction(node) {
                    const imports = new ImportMap().add('programs');
                    const selfModule = `instructions.${snakeCase(node.name)}`;

                    // Account/argument name conflicts.
                    const accountsAndArgsConflicts = getConflictsForInstructionAccountsAndArgs(node);
                    if (accountsAndArgsConflicts.length > 0) {
                        logWarn(
                            `[Lua] Accounts and args of instruction [${node.name}] have the following ` +
                                `conflicting attributes [${accountsAndArgsConflicts.join(', ')}]. ` +
                                `Thus, the conflicting arguments will be suffixed with "Arg". ` +
                                'You may want to rename the conflicting attributes.',
                        );
                    }

                    // Discriminator constants.
                    const discriminatorConstants = getDiscriminatorConstants({
                        discriminatorNodes: node.discriminators ?? [],
                        fields: node.arguments,
                        getImportFrom,
                        typeManifestVisitor,
                    });
                    imports.mergeWith(discriminatorConstants.imports);

                    // Arguments.
                    let hasOmitted = false;
                    const args = node.arguments.map(argument => {
                        const manifest = visit(argument.type, typeManifestVisitor);
                        imports.mergeWith(manifest.imports);

                        const hasDefaultValue = !!argument.defaultValue && isNode(argument.defaultValue, VALUE_NODES);
                        let defaultValue: string | null = null;
                        if (hasDefaultValue) {
                            const valueManifest = renderValueNode(argument.defaultValue!, getImportFrom);
                            imports.mergeWith(valueManifest.imports);
                            defaultValue = valueManifest.render;
                        }

                        const omitted = hasDefaultValue && argument.defaultValueStrategy === 'omitted';
                        hasOmitted = hasOmitted || omitted;

                        const name = accountsAndArgsConflicts.includes(argument.name)
                            ? `${argument.name}Arg`
                            : argument.name;

                        return {
                            codec: manifest.codec,
                            defaultValue: hasDefaultValue && !omitted ? defaultValue : null,
                            docType: manifest.docType,
                            docs: argument.docs ?? [],
                            name: snakeCase(name),
                            omittedValue: omitted ? defaultValue : null,
                        };
                    });

                    // Accounts. `isSigner: 'either'` is treated as not a signer
                    // in the generated builder (mirrors the Go renderer).
                    const accounts = node.accounts.map(account => ({
                        docs: account.docs ?? [],
                        isOptional: account.isOptional,
                        isSigner: account.isSigner === true,
                        isWritable: account.isWritable,
                        name: snakeCase(account.name),
                    }));

                    return createRenderMap(`instructions/${snakeCase(node.name)}.lua`, {
                        content: render('instructionsPage.njk', {
                            accounts,
                            args,
                            discriminatorConstants: discriminatorConstants.render,
                            hasAccounts: accounts.length > 0,
                            hasArgs: args.length > 0,
                            hasDefaultArgs: args.some(a => a.defaultValue !== null),
                            hasInputArgs: args.some(a => a.omittedValue === null),
                            hasOmitted,
                            imports: imports.toString(modulePrefix, selfModule),
                            instruction: node,
                            omittedStrategy: node.optionalAccountStrategy ?? 'programId',
                            programIdExpr: programIdExpr(program),
                            programName: snakeCase(program?.name ?? 'program'),
                        }),
                    });
                },

                visitProgram(node, { self }) {
                    program = node;
                    let renders = mergeRenderMaps([
                        ...node.accounts.map(account => visit(account, self)),
                        ...node.definedTypes.map(type => visit(type, self)),
                        ...getAllInstructionsWithSubs(node, {
                            leavesOnly: !renderParentInstructions,
                        }).map(ix => visit(ix, self)),
                    ]);

                    // Errors.
                    if (node.errors.length > 0) {
                        const errors = [...node.errors]
                            .sort((a, b) => a.code - b.code)
                            .map(error => ({
                                code: error.code,
                                constName: upperSnakeCase(error.name),
                                docs: error.docs ?? [],
                                message: luaStringLiteral(error.message),
                            }));
                        renders = addToRenderMap(renders, `errors.lua`, {
                            content: render('errorsPage.njk', { errors, program: node }),
                        });
                    }

                    program = null;
                    return renders;
                },

                visitRoot(node, { self }) {
                    const programsToExport = getAllPrograms(node);
                    const accountsToExport = getAllAccounts(node);
                    const instructionsToExport = getAllInstructionsWithSubs(node, {
                        leavesOnly: !renderParentInstructions,
                    });
                    const definedTypesToExport = getAllDefinedTypes(node);
                    const hasErrors = programsToExport.some(p => p.errors.length > 0);

                    const programs = programsToExport.map(p => ({
                        constPrefix: upperSnakeCase(p.name),
                        name: p.name,
                        publicKey: p.publicKey,
                        snakeName: snakeCase(p.name),
                    }));

                    const ctx = {
                        accounts: accountsToExport.map(a => snakeCase(a.name)),
                        definedTypes: definedTypesToExport.map(t => snakeCase(t.name)),
                        hasErrors,
                        instructions: instructionsToExport.map(i => snakeCase(i.name)),
                        prefix: modulePrefix,
                        programs,
                    };

                    return mergeRenderMaps([
                        createRenderMap({
                            ['init.lua']: { content: render('initPage.njk', ctx) },
                            ['programs.lua']:
                                programs.length > 0 ? { content: render('programsPage.njk', ctx) } : undefined,
                            ['shared/bigint.lua']: { content: render('sharedBigint.njk', ctx) },
                            ['shared/borsh.lua']: { content: render('sharedBorsh.njk', ctx) },
                            ['shared/pda.lua']: { content: render('sharedPda.njk', ctx) },
                            ['shared/pubkey.lua']: { content: render('sharedPubkey.njk', ctx) },
                            ['shared/sha256.lua']: { content: render('sharedSha256.njk', ctx) },
                        }),
                        ...programsToExport.map(p => visit(p, self)),
                    ]);
                },
            }),
        v => recordNodeStackVisitor(v, stack),
        v => recordLinkablesOnFirstVisitVisitor(v, linkables),
    );
}

function getConflictsForInstructionAccountsAndArgs(instruction: InstructionNode): string[] {
    const allNames = [
        ...instruction.accounts.map(account => account.name),
        ...instruction.arguments.map(argument => argument.name),
    ];
    const duplicates = allNames.filter((e, i, a) => a.indexOf(e) !== i);
    return [...new Set(duplicates)];
}
