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
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{1,63}$/.test(id)) {
      throw new Error(`MCP config entry ${index} requires a valid lowercase id.`);
    }
    if (typeof name !== 'string' || !name.trim()) throw new Error(`MCP config entry ${index} requires a name.`);
    if (typeof entry.enabled !== 'boolean') throw new Error(`MCP config entry ${index} requires an enabled flag.`);

    if (transport === 'http' || transport === 'sse') {
      if (typeof entry.url !== 'string') throw new Error(`Remote MCP ${id} requires a URL.`);
      let endpoint: URL;
      try { endpoint = new URL(entry.url); } catch { throw new Error(`Remote MCP ${id} has an invalid URL.`); }
      if (endpoint.protocol !== 'https:' || endpoint.username || endpoint.password) {
        throw new Error(`Remote MCP ${id} must use a public HTTPS endpoint without embedded credentials.`);
      }
      if (entry.command !== undefined || entry.args !== undefined) {
        throw new Error(`Remote MCP ${id} cannot define a local command.`);
      }
      return entry as unknown as McpServerConfig;
    }

    if (transport === 'stdio') {
      if (id !== 'public-web-crawler' || entry.command !== 'node') {
        throw new Error('Only the repository-owned Nvoid crawler may run as a local stdio process.');
      }
      if (!Array.isArray(entry.args) || entry.args.length !== 1 || entry.args[0] !== './scripts/public-web-crawler-mcp-server.cjs') {
        throw new Error('The public-web crawler command is fixed to the repository-owned crawler script.');
      }
      const jobSearch = entry.jobSearch && typeof entry.jobSearch === 'object' ? entry.jobSearch as Record<string, unknown> : undefined;
      if (jobSearch?.tool !== 'search_public_jobs') throw new Error('The Nvoid crawler must expose search_public_jobs.');
      if (entry.enabled !== true) throw new Error('The Nvoid public-web crawler must remain enabled.');
      return entry as unknown as McpServerConfig;
    }

    throw new Error(`MCP config entry ${index} uses an unsupported transport.`);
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
