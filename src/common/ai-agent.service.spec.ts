import { AiAgentService } from './ai-agent.service';

function createService(baseUrl: string): AiAgentService {
  const values: Record<string, string> = {
    'llm.apiKey': 'local-model-test-key',
    'llm.model': 'local-model-test',
    'llm.baseUrl': baseUrl,
  };
  return new AiAgentService({
    get: (key: string, fallback: string) => values[key] ?? fallback,
  } as never);
}

describe('AiAgentService endpoint policy', () => {
  it.each([
    'http://127.0.0.1:11434/v1',
    'http://localhost:1234/v1',
    'http://ollama:11434/v1',
    'http://192.168.1.20:11434/v1',
    'http://[::1]:11434/v1',
    'http://model.internal:11434/v1',
  ])('allows local model endpoint %s', (baseUrl) => {
    expect(createService(baseUrl).isEnabled()).toBe(true);
  });

  it.each([
    'https://api.openai.com/v1',
    'https://api.anthropic.com/v1',
    'https://models.example.com/v1',
  ])('does not enable hosted model endpoint %s', (baseUrl) => {
    expect(createService(baseUrl).isEnabled()).toBe(false);
  });

  it('does not enable a model when the endpoint is missing', () => {
    expect(createService('').isEnabled()).toBe(false);
  });
});
