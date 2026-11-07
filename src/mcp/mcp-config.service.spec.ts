import { McpConfigService } from './mcp-config.service';

describe('McpConfigService job discovery configuration', () => {
  it('keeps the public-web crawler as the only job source even when provider API credentials are present', () => {
    const keys = ['NAUKRI_MCP_URL', 'NAUKRI_MCP_TOKEN', 'SERPER_API_KEY', 'ADZUNA_APP_ID', 'ADZUNA_APP_KEY', 'JOOBLE_API_KEY'] as const;
    const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
    const previousConfigPath = process.env.MCP_SERVERS_CONFIG;
    process.env.MCP_SERVERS_CONFIG = './config/mcp-servers.test.json';
    process.env.NAUKRI_MCP_URL = 'https://mcp.example.test/naukri';
    process.env.NAUKRI_MCP_TOKEN = 'test-token';
    process.env.SERPER_API_KEY = 'test-serper-key';
    process.env.ADZUNA_APP_ID = 'test-adzuna-id';
    process.env.ADZUNA_APP_KEY = 'test-adzuna-key';
    process.env.JOOBLE_API_KEY = 'test-jooble-key';

    try {
      const service = new McpConfigService();
      const servers = service.load();

      expect(servers).toHaveLength(1);
      expect(servers[0]).toMatchObject({
        id: 'public-web-crawler',
        enabled: true,
        transport: 'stdio',
        jobSearch: { tool: 'search_public_jobs' },
      });
      expect(servers.some((server) => ['naukri', 'indeed', 'linkedin', 'glassdoor', 'serper-search', 'adzuna', 'jooble'].includes(server.id))).toBe(false);
    } finally {
      if (previousConfigPath === undefined) delete process.env.MCP_SERVERS_CONFIG;
      else process.env.MCP_SERVERS_CONFIG = previousConfigPath;
      for (const key of keys) {
        if (previous[key] === undefined) delete process.env[key];
        else process.env[key] = previous[key];
      }
    }
  });
});
