import { Injectable, Logger } from '@nestjs/common';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { McpServerConfig } from '../config/mcp-config.types';

@Injectable()
export class McpConfigService {
  private readonly logger = new Logger(McpConfigService.name);
  private servers: McpServerConfig[] = [];

  load(): McpServerConfig[] {
    const configPath = resolve(process.cwd(), './config/mcp-servers.json');
    if (!existsSync(configPath)) {
      this.logger.warn(`MCP configuration file not found at ${configPath}; no MCP servers will be connected.`);
      this.servers = [];
      return this.servers;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(configPath, 'utf8'));
    } catch (error) {
      throw new Error(`Unable to parse MCP config file: ${this.errorMessage(error)}`);
    }

    if (!Array.isArray(parsed)) throw new Error('MCP config must be a JSON array.');

    const ids = new Set<string>();
    const servers = parsed.map((entry, index) => this.validateEntry(entry, index));
    for (const server of servers) {
      if (ids.has(server.id)) throw new Error(`Duplicate MCP server id: ${server.id}`);
      ids.add(server.id);
    }

    const resolved = servers.map((server) => this.resolveEnvironment(server));
    this.servers = resolved;
    return this.servers;
  }

  getAll(): McpServerConfig[] {
    return this.servers;
  }

  getEnabled(): McpServerConfig[] {
    return this.servers.filter((server) => server.enabled);
  }

  getById(id: string): McpServerConfig | undefined {
    return this.servers.find((server) => server.id === id);
  }

  private validateEntry(value: unknown, index: number): McpServerConfig {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error(`MCP config entry ${index} must be an object.`);
    }
    const entry = value as Record<string, unknown>;
    const id = entry.id;
    const name = entry.name;
    const transport = entry.transport;
    if (typeof name !== 'string' || !name.trim()) throw new Error('The public-web crawler requires a name.');
    if (entry.enabled !== true) throw new Error('The Nvoid public-web crawler must be enabled.');
    const jobSearch = entry.jobSearch && typeof entry.jobSearch === 'object' ? entry.jobSearch as Record<string, unknown> : undefined;
    if (jobSearch?.tool !== 'search_public_jobs') throw new Error('The public-web crawler must expose search_public_jobs as its job-search tool.');
    if (id !== 'public-web-crawler') {
      throw new Error('Only the Nvoid-owned public-web crawler is permitted in the MCP runtime configuration.');
    }
    if (transport !== 'stdio' || entry.command !== 'node') {
      throw new Error('The public-web crawler must run as a local Node.js stdio process. Remote HTTP and SSE MCP endpoints are disabled.');
    }
    if (!Array.isArray(entry.args) || entry.args.length !== 1 || entry.args[0] !== './scripts/public-web-crawler-mcp-server.cjs') {
      throw new Error('The public-web crawler command is fixed to the repository-owned crawler script.');
    }
    return entry as unknown as McpServerConfig;
  }

  private resolveEnvironment<T>(value: T): T {
    if (typeof value === 'string') {
      return value.replace(/\$\{([A-Z0-9_]+)\}/g, (_match, key: string) => process.env[key] ?? `\${${key}}`) as T;
    }
    if (Array.isArray(value)) return value.map((item) => this.resolveEnvironment(item)) as T;
    if (value && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, this.resolveEnvironment(item)])) as T;
    }
    return value;
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
