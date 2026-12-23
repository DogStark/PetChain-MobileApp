/**
 * TypeScript client SDK generator for the PetChain API.
 *
 * Generates a fully-typed Axios-based client from the OpenAPI spec.
 *
 * Usage:
 *   npx ts-node backend/docs/sdk/generateClient.ts
 *
 * Output: backend/docs/sdk/generated/petchain-client.ts
 */

import * as fs from 'fs';
import * as path from 'path';

// ─── Types ────────────────────────────────────────────────────────────────────

interface EndpointDef {
  method: string;
  path: string;
  operationId: string;
  summary: string;
  tags: string[];
  hasBody: boolean;
  hasPathParams: boolean;
  hasQueryParams: boolean;
  security: boolean;
}

interface SchemaSnapshot {
  version: string;
  endpoints: Record<string, { method: string; path: string; hasBody: boolean }>;
  schemas: Record<string, Record<string, string>>;
}

// ─── Extract endpoints from spec ─────────────────────────────────────────────

function extractEndpoints(spec: Record<string, unknown>): EndpointDef[] {
  const endpoints: EndpointDef[] = [];
  const paths = spec.paths as Record<string, Record<string, unknown>>;

  for (const [pathStr, pathItem] of Object.entries(paths)) {
    for (const [method, operation] of Object.entries(pathItem)) {
      if (!['get', 'post', 'put', 'patch', 'delete'].includes(method)) continue;

      const op = operation as Record<string, unknown>;
      const params = (op.parameters as Array<Record<string, unknown>>) || [];

      endpoints.push({
        method: method.toUpperCase(),
        path: pathStr,
        operationId:
          (op.operationId as string) || `${method}_${pathStr.replace(/[^a-zA-Z0-9]/g, '_')}`,
        summary: (op.summary as string) || '',
        tags: (op.tags as string[]) || [],
        hasBody: !!op.requestBody,
        hasPathParams: params.some((p) => p.in === 'path'),
        hasQueryParams: params.some((p) => p.in === 'query'),
        security: Array.isArray(op.security) ? op.security.length > 0 : !!spec.security,
      });
    }
  }

  return endpoints;
}

// ─── Breaking-change detection ────────────────────────────────────────────────

function resolveType(schema: Record<string, unknown> | undefined): string {
  if (!schema) return 'unknown';
  if (schema.$ref) return String(schema.$ref);
  if (schema.type === 'array') {
    return `array<${resolveType(schema.items as Record<string, unknown> | undefined)}>`;
  }
  return String(schema.type ?? 'unknown');
}

function buildSnapshot(spec: Record<string, unknown>, endpoints: EndpointDef[]): SchemaSnapshot {
  const info = (spec.info as Record<string, unknown>) || {};
  const version = String(info.version ?? '0.0.0');

  const endpointMap: SchemaSnapshot['endpoints'] = {};
  for (const e of endpoints) {
    endpointMap[e.operationId] = { method: e.method, path: e.path, hasBody: e.hasBody };
  }

  const schemas: SchemaSnapshot['schemas'] = {};
  const components = (spec.components as Record<string, unknown>) || {};
  const rawSchemas = (components.schemas as Record<string, Record<string, unknown>>) || {};
  for (const [name, schema] of Object.entries(rawSchemas)) {
    const props = (schema.properties as Record<string, Record<string, unknown>>) || {};
    const fields: Record<string, string> = {};
    for (const [field, fieldSchema] of Object.entries(props)) {
      fields[field] = resolveType(fieldSchema);
    }
    schemas[name] = fields;
  }

  return { version, endpoints: endpointMap, schemas };
}

function detectBreakingChanges(prev: SchemaSnapshot, next: SchemaSnapshot): string[] {
  const issues: string[] = [];

  // Removed endpoints
  for (const [opId, prevEp] of Object.entries(prev.endpoints)) {
    const nextEp = next.endpoints[opId];
    if (!nextEp) {
      issues.push(`Removed endpoint: ${prevEp.method} ${prevEp.path} (${opId})`);
    } else if (nextEp.method !== prevEp.method || nextEp.path !== prevEp.path) {
      issues.push(`Changed endpoint signature: ${opId}`);
    }
  }

  // Removed fields or changed types in schemas
  for (const [schemaName, prevFields] of Object.entries(prev.schemas)) {
    const nextFields = next.schemas[schemaName];
    if (!nextFields) {
      issues.push(`Removed schema: ${schemaName}`);
      continue;
    }
    for (const [field, prevType] of Object.entries(prevFields)) {
      if (!(field in nextFields)) {
        issues.push(`Removed field: ${schemaName}.${field}`);
      } else if (nextFields[field] !== prevType) {
        issues.push(`Changed type: ${schemaName}.${field} (${prevType} -> ${nextFields[field]})`);
      }
    }
  }

  return issues;
}

function isMajorBump(prevVersion: string, nextVersion: string): boolean {
  const prevMajor = parseInt(prevVersion.split('.')[0] || '0', 10);
  const nextMajor = parseInt(nextVersion.split('.')[0] || '0', 10);
  return nextMajor > prevMajor;
}

// ─── Generate method signature ────────────────────────────────────────────────

function generateMethod(endpoint: EndpointDef): string {
  const {
    method,
    path: pathStr,
    operationId,
    summary,
    hasBody,
    hasPathParams,
    hasQueryParams,
  } = endpoint;

  // Build parameter list
  const params: string[] = [];
  if (hasPathParams) {
    // Extract path param names
    const pathParams = (pathStr.match(/\{([^}]+)\}/g) || []).map((p) => p.slice(1, -1));
    for (const param of pathParams) {
      params.push(`${param}: string`);
    }
  }
  if (hasBody) {
    params.push('body: Record<string, unknown>');
  }
  if (hasQueryParams) {
    params.push('params?: Record<string, unknown>');
  }

  // Build URL with path param substitution
  const urlExpr = pathStr.replace(
    /\{([^}]+)\}/g,
    (_match, param) => `\${encodeURIComponent(${param})}`,
  );

  // Build axios call
  const axiosArgs: string[] = [`\`${urlExpr}\``];
  if (hasBody) axiosArgs.push('body');
  if (hasQueryParams) axiosArgs.push('{ params }');

  const axiosMethod = method.toLowerCase();
  let axiosCall: string;
  if (method === 'GET' || method === 'DELETE') {
    axiosCall = hasQueryParams
      ? `this.client.${axiosMethod}(\`${urlExpr}\`, { params })`
      : `this.client.${axiosMethod}(\`${urlExpr}\`)`;
  } else {
    axiosCall = hasQueryParams
      ? `this.client.${axiosMethod}(\`${urlExpr}\`, body, { params })`
      : `this.client.${axiosMethod}(\`${urlExpr}\`, ${hasBody ? 'body' : 'undefined'})`;
  }

  return `
  /**
   * ${summary}
   * ${method} ${pathStr}
   */
  async ${operationId}(${params.join(', ')}): Promise<AxiosResponse> {
    return ${axiosCall};
  }`;
}

// ─── Generate full SDK file ───────────────────────────────────────────────────

function generateSdkFile(endpoints: EndpointDef[]): string {
  const methods = endpoints.map(generateMethod).join('\n');

  return `/**
 * PetChain API — TypeScript Client SDK
 *
 * Auto-generated from OpenAPI spec. Do not edit manually.
 * Regenerate with: npx ts-node backend/docs/sdk/generateClient.ts
 *
 * Generated: ${new Date().toISOString()}
 */

import axios, { type AxiosInstance, type AxiosResponse, type AxiosRequestConfig } from 'axios';

// ─── Configuration ────────────────────────────────────────────────────────────

export interface PetChainClientConfig {
  /** API base URL (default: https://api.petchain.app/api) */
  baseUrl?: string;
  /** JWT access token for authenticated requests */
  token?: string;
  /** Request timeout in milliseconds (default: 10000) */
  timeoutMs?: number;
  /** Custom Axios config to merge */
  axiosConfig?: AxiosRequestConfig;
}

// ─── Client class ─────────────────────────────────────────────────────────────

export class PetChainClient {
  private client: AxiosInstance;
  private token: string | null = null;

  constructor(config: PetChainClientConfig = {}) {
    const {
      baseUrl = 'https://api.petchain.app/api',
      token,
      timeoutMs = 10000,
      axiosConfig = {},
    } = config;

    this.client = axios.create({
      baseURL: baseUrl,
      timeout: timeoutMs,
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      ...axiosConfig,
    });

    if (token) {
      this.setToken(token);
    }

    // Request interceptor — inject auth token
    this.client.interceptors.request.use((requestConfig) => {
      if (this.token) {
        requestConfig.headers = requestConfig.headers ?? {};
        requestConfig.headers.Authorization = \`Bearer \${this.token}\`;
      }
      return requestConfig;
    });

    // Response interceptor — normalize errors
    this.client.interceptors.response.use(
      (response) => response,
      (error) => {
        if (axios.isAxiosError(error)) {
          const status = error.response?.status;
          const data = error.response?.data as { error?: { message?: string; code?: string } } | undefined;
          const message = data?.error?.message || error.message;
          const code = data?.error?.code || \`HTTP_\${status}\`;
          throw new PetChainApiError(message, code, status);
        }
        throw error;
      },
    );
  }

  /** Set or update the JWT access token */
  setToken(token: string): void {
    this.token = token;
  }

  /** Clear the stored token (e.g. on logout) */
  clearToken(): void {
    this.token = null;
  }

  // ─── Generated methods ─────────────────────────────────────────────────────
${methods}
}

// ─── Error class ──────────────────────────────────────────────────────────────

export class PetChainApiError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = 'PetChainApiError';
  }
}

// ─── Factory function ─────────────────────────────────────────────────────────

/**
 * Create a pre-configured PetChain API client.
 *
 * @example
 * \`\`\`ts
 * const client = createPetChainClient({ token: 'your-jwt-token' });
 * const pets = await client.listPets();
 * \`\`\`
 */
export function createPetChainClient(config?: PetChainClientConfig): PetChainClient {
  return new PetChainClient(config);
}

export default PetChainClient;
`;
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log('🔧 Generating PetChain TypeScript client SDK...');

  // Dynamically import the spec (avoids circular dep issues at generation time)
  const { openApiSpec } = await import('../openapi/spec');

  const spec = openApiSpec as unknown as Record<string, unknown>;
  const endpoints = extractEndpoints(spec);
  console.log(
    `   Found ${endpoints.length} endpoints across ${new Set(endpoints.map((e) => e.tags[0])).size} tags`,
  );

  const outputDir = path.join(__dirname, 'generated');
  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  // Breaking-change detection against the previously generated snapshot
  const snapshotPath = path.join(outputDir, 'schema-snapshot.json');
  const nextSnapshot = buildSnapshot(spec, endpoints);
  if (fs.existsSync(snapshotPath)) {
    const prevSnapshot = JSON.parse(fs.readFileSync(snapshotPath, 'utf-8')) as SchemaSnapshot;
    const breaking = detectBreakingChanges(prevSnapshot, nextSnapshot);
    if (breaking.length > 0 && !isMajorBump(prevSnapshot.version, nextSnapshot.version)) {
      console.error('❌ Breaking OpenAPI changes detected without a major version bump:');
      for (const issue of breaking) {
        console.error(`   - ${issue}`);
      }
      console.error(
        `   Previous version: ${prevSnapshot.version}, current version: ${nextSnapshot.version}`,
      );
      process.exit(1);
    }
  }

  const sdkContent = generateSdkFile(endpoints);
  const outputPath = path.join(outputDir, 'petchain-client.ts');
  fs.writeFileSync(outputPath, sdkContent, 'utf-8');
  fs.writeFileSync(snapshotPath, JSON.stringify(nextSnapshot, null, 2), 'utf-8');

  console.log(`✅ SDK generated: ${outputPath}`);
  console.log(`   Version: ${nextSnapshot.version}`);
}

main().catch((err) => {
  console.error('❌ SDK generation failed:', err);
  process.exit(1);
});
