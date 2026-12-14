import { BlockRegistry } from './blocks.js';
import { agent2Block } from './blocks/agent2.js';
import { cellCheckBlock } from './blocks/cell-check.js';
import { agentBlock, approvalBlock, routeBlock, templateBlock } from './blocks/control.js';
import { documentsBlock, readDocumentBlock } from './blocks/documents.js';
import { entityTableBlock } from './blocks/entity-table.js';
import { classifyBlock, extractBlock, modelBlock } from './blocks/model.js';
import { callOperationBlock } from './blocks/operation.js';
import { planBlock } from './blocks/plan.js';
import { refineBlock } from './blocks/refine.js';
import { researchFigureBlock } from './blocks/research-figure.js';
import { scopeBlock } from './blocks/scope.js';
import {
  answerBlock,
  evidenceGateBlock,
  overviewFinalizeBlock,
  rerankBlock,
  retrieveBlock,
  synthesizeBlock,
} from './blocks/retrieval.js';
import { screenBlock } from './blocks/screen.js';
import { sourceCheckBlock } from './blocks/source-check.js';
import { tableBlock } from './blocks/table.js';
import { toolBlock } from './blocks/tools.js';

export const builtinBlocks = () =>
  new BlockRegistry()
    .register(modelBlock)
    .register(extractBlock)
    .register(classifyBlock)
    .register(retrieveBlock)
    .register(rerankBlock)
    .register(synthesizeBlock)
    .register(evidenceGateBlock)
    .register(overviewFinalizeBlock)
    .register(answerBlock)
    .register(templateBlock)
    .register(routeBlock)
    .register(approvalBlock)
    .register(agentBlock)
    .register(agent2Block)
    .register(sourceCheckBlock)
    .register(documentsBlock)
    .register(readDocumentBlock)
    .register(tableBlock)
    .register(entityTableBlock)
    .register(toolBlock)
    .register(callOperationBlock)
    .register(cellCheckBlock)
    .register(researchFigureBlock)
    .register(planBlock)
    .register(refineBlock)
    .register(screenBlock)
    .register(scopeBlock);
