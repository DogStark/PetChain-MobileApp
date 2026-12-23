import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';

interface OpenApiOperation {
  operationId?: string;
}

interface OpenApiPathItem {
  [method: string]: OpenApiOperation | unknown;
}

interface OpenApiSpec {
  paths?: Record<string, OpenApiPathItem>;
}

const HTTP_METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];

function loadSpec(specPath: string): OpenApiSpec {
  const raw = fs.readFileSync(specPath, 'utf8');
  if (specPath.endsWith('.json')) {
    return JSON.parse(raw) as OpenApiSpec;
  }
  return yaml.load(raw) as OpenApiSpec;
}

function normalizePath(p: string): string {
  return p.replace(/\{[^}]+\}/g, '{}').replace(/\/+$/, '') || '/';
}

function collectSpecRoutes(spec: OpenApiSpec): Set<string> {
  const routes = new Set<string>();
  for (const [routePath, item] of Object.entries(spec.paths ?? {})) {
    for (const method of HTTP_METHODS) {
      if (item && typeof item === 'object' && method in item) {
        routes.add(`${method.toUpperCase()} ${normalizePath(routePath)}`);
      }
    }
  }
  return routes;
}

function collectOperationIds(spec: OpenApiSpec): { missing: string[]; duplicates: string[] } {
  const seen = new Map<string, string[]>();
  const missing: string[] = [];

  for (const [routePath, item] of Object.entries(spec.paths ?? {})) {
    for (const method of HTTP_METHODS) {
      const op = item && typeof item === 'object' ? (item[method] as OpenApiOperation | undefined) : undefined;
      if (!op || typeof op !== 'object') continue;
      const label = `${method.toUpperCase()} ${routePath}`;
      if (!op.operationId || !op.operationId.trim()) {
        missing.push(label);
        continue;
      }
      const existing = seen.get(op.operationId) ?? [];
      existing.push(label);
      seen.set(op.operationId, existing);
    }
  }

  const duplicates: string[] = [];
  for (const [operationId, labels] of seen.entries()) {
    if (labels.length > 1) {
      duplicates.push(`${operationId} (${labels.join(', ')})`);
    }
  }

  return { missing, duplicates };
}

function extractApiEndpoints(source: string): string[] {
  const endpoints: string[] = [];
  const regex = /['"`](\/[A-Za-z0-9_\-./{}:]+)['"`]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(source)) !== null) {
    endpoints.push(match[1]);
  }
  return endpoints;
}

function main(): void {
  const args = process.argv.slice(2);
  const schemaOnly = args.includes('--schema-only');
  const docsDir = path.resolve(__dirname, '..');
  const specPath = path.join(docsDir, 'openapi.yaml');
  const jsonSpecPath = path.join(docsDir, 'openapi.json');
  const endpointsPath = path.resolve(__dirname, '../../src/constants/apiEndpoints.ts');

  const errors: string[] = [];

  const spec = loadSpec(fs.existsSync(specPath) ? specPath : jsonSpecPath);

  const { missing, duplicates } = collectOperationIds(spec);
  if (missing.length > 0) {
    errors.push(`Missing operationId for: ${missing.join(', ')}`);
  }
  if (duplicates.length > 0) {
    errors.push(`Duplicate operationId: ${duplicates.join('; ')}`);
  }

  if (!schemaOnly) {
    if (!fs.existsSync(endpointsPath)) {
      errors.push(`API_ENDPOINTS source not found at ${endpointsPath}`);
    } else {
      const specRoutes = collectSpecRoutes(spec);
      const endpointsSource = fs.readFileSync(endpointsPath, 'utf8');
      const endpoints = extractApiEndpoints(endpointsSource);
      const missingRoutes = endpoints.filter((endpoint) => {
        const normalized = normalizePath(endpoint);
        return !Array.from(specRoutes).some((route) => route.endsWith(` ${normalized}`));
      });
      if (missingRoutes.length > 0) {
        errors.push(`API_ENDPOINTS routes missing from OpenAPI spec: ${missingRoutes.join(', ')}`);
      }
    }
  }

  if (errors.length > 0) {
    console.error('OpenAPI spec validation failed:');
    for (const error of errors) {
      console.error(`  - ${error}`);
    }
    process.exit(1);
  }

  console.log(`OpenAPI spec validation passed${schemaOnly ? ' (schema-only)' : ''}.`);
}

main();
