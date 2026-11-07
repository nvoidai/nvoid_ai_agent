import { McpConfigService } from './mcp-config.service';

describe('McpConfigService public job-search sources', () => {
  it('loads the local crawler and configured free HTTPS job MCP servers', () => {
    const service = new McpConfigService();
    const servers = service.load();
    const crawler = servers.find((server) => server.id === 'public-web-crawler');
    const remote = servers.filter((server) => server.enabled && server.transport === 'http');

    expect(crawler).toMatchObject({
      enabled: true,
      transport: 'stdio',
      command: 'node',
      args: ['./scripts/public-web-crawler-mcp-server.cjs'],
      jobSearch: { tool: 'search_public_jobs' },
    });
    expect(remote.length).toBeGreaterThanOrEqual(12);
    for (const server of remote) {
      expect(server.url).toMatch(/^https:\/\//);
      expect(server.headers ?? {}).toEqual({});
    }
  });

  it('does not load MCP endpoint overrides from environment variables', () => {
    const previous = process.env.MCP_SERVERS_CONFIG;
    process.env.MCP_SERVERS_CONFIG = 'https://untrusted.example/mcp';
    try {
      const servers = new McpConfigService().load();
      expect(servers.some((server) => server.id === 'public-web-crawler')).toBe(true);
      expect(servers.some((server) => server.url === 'https://untrusted.example/mcp')).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.MCP_SERVERS_CONFIG;
      else process.env.MCP_SERVERS_CONFIG = previous;
    }
  });
});
