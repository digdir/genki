import type { PlatformModuleFactory } from '../platform-modules.js';
import { buildingBlocksModule } from '../building-blocks.js';
import { blockUsageModule } from '../block-usage.js';
import { blockReviewsModule } from '../block-reviews.js';
import { blockCatalogueModule } from '../block-catalogue.js';
import { blockArchiveModule } from '../block-archive.js';
import { blockDraftsModule } from '../block-drafts.js';
import { blockImportModule } from '../block-import-routes.js';
import { assemblyModule } from '../assembly.js';
import { lookStylesheetsModule } from '../look-stylesheets.js';
import { blockCasesModule } from '../block-cases.js';
import { realAnswersModule } from '../real-answers.js';
import { liveDraftsModule } from '../live-drafts/module.js';
import { themesModule } from '../themes.js';
import { skillsModule } from '../skills.js';
import { playgroundModule } from '../playground.js';
import { engineSwitchesModule } from '../engine-switches.js';
import { knowledgeEndpointsModule } from '../knowledge-endpoints.js';
import { stateRegisterModule } from '../state-register.js';
import { demosModule } from '../demo-routes.js';
import { demoDirectorModule } from '../demo-director-routes.js';
import { demoCutModule } from '../demo-cut-routes.js';
import { assistantModule } from '../assistant.js';
import { proposalsModule } from '../proposals.js';
import { connectorsModule } from '../connectors.js';
import { governanceModule } from '../governance.js';
import { serviceTemplateModule } from '../service-template.js';
import { stepBlocksModule } from '../step-blocks.js';
import { stepOperationsModule } from '../step-operations.js';
import { recipesModule } from '../recipes.js';
import { traceConnectionsModule } from '../trace-connections.js';
import { strategyCatalogueModule } from '../strategy-catalogue.js';
import { toolCatalogueModule } from '../tool-catalogue.js';
import { definitionCompletionModule } from '../definition-completion.js';
import { datasetUploadsModule } from '../dataset-uploads.js';
import { keptDocumentsModule } from '../kept-documents.js';
import { datasetDeleteModule } from '../dataset-delete.js';
import { datasetSearchModule } from '../dataset-search.js';
import { datasetEnrichmentModule } from '../dataset-enrichment.js';
import { qualityModule } from '../quality.js';
import { batchRunsModule } from '../batch-run-routes.js';
import { projectsModule } from '../project-routes.js';
import { resultReviewsModule } from '../result-reviews.js';
import { tenantRunCancelModule } from '../tenant-run-cancel.js';
import { createTenantRunApprovalModule } from '../tenant-run-approval.js';
import { quotaRequestsModule } from '../quota-requests.js';
import { operatorInboxModule } from '../operator-inbox.js';
import { platformStatusModule } from '../platform-status.js';
import { userPreferencesModule } from '../user-preferences.js';
import { featureFlagsModule } from '../feature-flags.js';
import { onboardingModule } from '../onboarding.js';
import { maskinportenClientsModule } from '../maskinporten-clients.js';
import { triggersModule } from '../triggers.js';
import { serviceLifecycleModule } from '../service-lifecycle.js';
import { stepFlowArchiveModule } from '../step-flow-archive.js';
import { techniquesModule } from '../techniques.js';
import { serviceEnvironmentsModule } from '../service-environments.js';
import { serviceCostCapModule } from '../service-cost-cap.js';
import { environmentBlocksModule } from '../environment-blocks.js';
import { operatorModelsModule } from '../operator-models.js';
import { platformSecretsModule } from '../platform-secrets.js';
import { operatorOperationsModule } from '../operator-operations.js';
import { operationGovernanceModule } from '../operation-governance.js';
import { operationDescriptorsModule } from '../operation-descriptors.js';
import { modelMatrixModule } from '../model-matrix.js';
import { hooksModule } from '../hooks.js';
import { pluginsModule } from '../plugins.js';
import { diagnosticsModule } from '../diagnostics.js';
import { taskExportModule } from '../task-export.js';
import { schemasModule } from '../schemas.js';
import { frontendOpenApiModule } from '../frontend-openapi.js';
import { servicesOpenApiModule } from '../openapi/services.js';
import { workOpenApiModule } from '../openapi/work.js';

export const platformModules: PlatformModuleFactory[] = [
  buildingBlocksModule,
  blockUsageModule,
  blockReviewsModule,
  blockCatalogueModule,
  blockArchiveModule,
  blockDraftsModule,
  blockImportModule,
  assemblyModule,
  lookStylesheetsModule,
  blockCasesModule,
  realAnswersModule,
  liveDraftsModule,
  themesModule,
  skillsModule,
  playgroundModule,
  engineSwitchesModule,
  knowledgeEndpointsModule,
  stateRegisterModule,
  demosModule,
  demoDirectorModule,
  demoCutModule,
  assistantModule,
  proposalsModule,
  connectorsModule,
  governanceModule,
  serviceTemplateModule,
  stepBlocksModule,
  stepOperationsModule,
  recipesModule,
  traceConnectionsModule,
  strategyCatalogueModule,
  toolCatalogueModule,
  definitionCompletionModule,
  datasetUploadsModule,
  keptDocumentsModule,
  datasetDeleteModule,
  datasetSearchModule,
  datasetEnrichmentModule,
  qualityModule,
  batchRunsModule,
  projectsModule,
  resultReviewsModule,
  tenantRunCancelModule,
  createTenantRunApprovalModule,
  quotaRequestsModule,
  operatorInboxModule,
  platformStatusModule,
  userPreferencesModule,
  featureFlagsModule,
  onboardingModule,
  maskinportenClientsModule,
  triggersModule,
  serviceLifecycleModule,
  stepFlowArchiveModule,
  techniquesModule,
  serviceEnvironmentsModule,
  serviceCostCapModule,
  environmentBlocksModule,
  operatorModelsModule,
  platformSecretsModule,
  operatorOperationsModule,
  operationGovernanceModule,
  operationDescriptorsModule,
  modelMatrixModule,
  hooksModule,
  pluginsModule,
  diagnosticsModule,
  taskExportModule,
  schemasModule,
  frontendOpenApiModule,
  servicesOpenApiModule,
  workOpenApiModule,
];
