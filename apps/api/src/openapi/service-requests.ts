import { createRoute, z, type RouteConfig } from '@hono/zod-openapi';
import { changeReason, problemContent } from '../http.js';
import { serviceRequestProblems, ShareRequestBody } from '../service-requests.js';

const pathParam = (name: string, example: string) =>
  z.string().openapi({ param: { name, in: 'path' }, example });

const json = <T extends z.ZodType>(schema: T, description: string) => ({
  description,
  content: { 'application/json': { schema } },
});
const problem = (description: string) => ({ description, content: problemContent });

const state = z.enum(['pending', 'approved', 'rejected']);
const sharing = z.union([z.literal('*'), z.array(z.string().regex(/^\d{9}$/))]);

const ServiceRequest = z
  .object({
    id: z.string(),
    type: z.enum(['address', 'share']),
    service: z.string(),
    state,
    reason: z.string(),
    requestedBy: z.string(),
    requestedByName: z.string().optional(),
    requestedAt: z.string(),
    availableTo: sharing
      .optional()
      .openapi({ description: 'For a share: everyone, or the organisations asked for' }),
    decision: z
      .object({
        by: z.string(),
        byName: z.string().optional(),
        at: z.string(),
        reason: z.string(),
        hostname: z
          .string()
          .optional()
          .openapi({ description: 'The address given on an approved address request' }),
        version: z
          .number()
          .int()
          .optional()
          .openapi({ description: 'The version published with the sharing on an approved share' }),
      })
      .optional(),
  })
  .openapi('ServiceRequest');

const params = z.object({
  tenant: pathParam('tenant', '991825827'),
  service: pathParam('service', 'klarsprak'),
});
const decisionParams = z.object({
  tenant: pathParam('tenant', '991825827'),
  id: pathParam('id', '7d4c1b3e-1f0a-4e2b-9c8d-5a6b7c8d9e0f'),
});

const ownerRead = {
  401: problem('Not signed in'),
  404: problem('The tenant is not reachable for the caller, or no such service'),
};
const ownerWrite = {
  400: problem('Missing change-reason, or an invalid body'),
  401: problem('Not signed in'),
  403: problem('Missing manage-services'),
  404: problem('The tenant is not reachable for the caller, or no such service'),
};
const operatorOnly = { 401: problem('Not signed in'), 403: problem('Not an operator') };

export const serviceRequestRoutes: RouteConfig[] = [
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/services/{service}/address-requests',
    summary:
      "The service's requests for an address, newest first, and whether only an operator can give one now (lockdown). Any member",
    request: { params },
    responses: {
      200: json(
        z.object({ operatorOnly: z.boolean(), data: z.array(ServiceRequest) }),
        'The requests',
      ),
      ...ownerRead,
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/services/{service}/address-requests',
    summary:
      'In lockdown, ask an operator to give the service an address; the change-reason is the reason for the request. Needs manage-services; audited. Asking again while one waits returns the waiting request',
    request: { params, headers: changeReason },
    responses: {
      200: json(ServiceRequest, 'A request was waiting already'),
      201: json(ServiceRequest, 'Requested'),
      ...ownerWrite,
      409: problem(
        `${serviceRequestProblems.notNeeded}: not in lockdown, or the caller is an operator, so POST /tenants/{tenant}/services/{service}/address gives it directly. ${serviceRequestProblems.hasAddress}: the service has an address already`,
      ),
    },
  }),
  createRoute({
    method: 'get',
    path: '/tenants/{tenant}/services/{service}/share-requests',
    summary:
      "The service's requests to be shared with other organisations, newest first, and whom it is shared with now. Any member",
    request: { params },
    responses: {
      200: json(
        z.object({ availableTo: sharing.nullable(), data: z.array(ServiceRequest) }),
        'The requests',
      ),
      ...ownerRead,
    },
  }),
  createRoute({
    method: 'post',
    path: '/tenants/{tenant}/services/{service}/share-requests',
    summary:
      'Ask an operator to share the service with every organisation or with the ones named; the change-reason is the reason for the request. Needs manage-services; audited. Asking for the same again while it waits returns the waiting request',
    request: {
      params,
      headers: changeReason,
      body: {
        required: true,
        content: { 'application/json': { schema: ShareRequestBody } },
      },
    },
    responses: {
      200: json(ServiceRequest, 'The same request was waiting already'),
      201: json(ServiceRequest, 'Requested'),
      ...ownerWrite,
      400: problem(
        'Missing change-reason, or an invalid body: availableTo is "*" or 1 to 50 org numbers, never the organisation itself',
      ),
      409: problem(
        `${serviceRequestProblems.pending}: another share request waits for a decision. ${serviceRequestProblems.alreadyShared}: the service is shared so already`,
      ),
    },
  }),
  createRoute({
    method: 'get',
    path: '/operator/service-requests',
    summary: 'Address and share requests from every organisation, newest first. Operators only',
    request: {
      query: z.object({ state: state.optional(), type: z.enum(['address', 'share']).optional() }),
    },
    responses: {
      200: json(
        z.object({
          data: z.array(ServiceRequest.extend({ tenant: z.string(), tenantName: z.string() })),
        }),
        'The requests',
      ),
      400: problem('Unknown state or type'),
      ...operatorOnly,
    },
  }),
  ...(['approve', 'decline'] as const).map((decision) =>
    createRoute({
      method: 'post',
      path: `/operator/service-requests/{tenant}/{id}/${decision}`,
      summary:
        decision === 'approve'
          ? "Approve: an address request gives the address as POST /tenants/{tenant}/services/{service}/address does, as the operator; a share request sets the service's sharing as PUT /operator/shared-services does, adding to whom it is shared with. Operators only; audited in the organisation's log with the change-reason"
          : "Decline: nothing changes for the service. Operators only; audited in the organisation's log with the change-reason",
      request: { params: decisionParams, headers: changeReason },
      responses: {
        200: json(ServiceRequest, decision === 'approve' ? 'Approved and carried out' : 'Declined'),
        400: problem(
          decision === 'approve'
            ? 'Missing change-reason, or the address or sharing could not be given'
            : 'Missing change-reason',
        ),
        ...operatorOnly,
        404: problem('No such request'),
        409: problem(`${serviceRequestProblems.decided}: the request is already decided`),
        ...(decision === 'approve'
          ? { 422: problem('The service is gone or archived since the request') }
          : {}),
      },
    }),
  ),
];
