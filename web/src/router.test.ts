import { describe, expect, it } from 'vitest';
import { DEFAULT_WORKFLOW_ID, hrefFor, parse } from './router';

describe('router', () => {
  it('parses root, build, runs, lab, and alerts routes', () => {
    expect(parse('/')).toEqual({ name: 'root' });
    expect(parse('/build')).toEqual({ name: 'build', workflowId: DEFAULT_WORKFLOW_ID });
    expect(parse('/build/my-wf')).toEqual({ name: 'build', workflowId: 'my-wf' });
    expect(parse('/runs')).toEqual({ name: 'runs' });
    expect(parse('/lab')).toEqual({ name: 'lab' });
    expect(parse('/alerts')).toEqual({ name: 'alerts' });
  });

  it('parses /runs/:runId with lens and step query parameters', () => {
    expect(parse('/runs/run_123', '?lens=replay&step=s4')).toEqual({
      name: 'run',
      runId: 'run_123',
      lens: 'replay',
      stepId: 's4',
    });
    expect(parse('/runs/run_123', '?lens=invalid&step=')).toEqual({
      name: 'run',
      runId: 'run_123',
      lens: 'board',
      stepId: null,
    });
  });

  it('rejects malformed percent-encoding and encoded path separators', () => {
    expect(parse('/build/%E0%A4%A')).toEqual({ name: 'root' });
    expect(parse('/build/foo%2Fbar')).toEqual({ name: 'root' });
    expect(parse('/runs/foo%5Cbar')).toEqual({ name: 'root' });
    expect(parse('/runs/foo%00bar')).toEqual({ name: 'root' });
  });

  it('builds canonical hrefs via hrefFor', () => {
    expect(hrefFor({ name: 'root' })).toBe(`/build/${DEFAULT_WORKFLOW_ID}`);
    expect(hrefFor({ name: 'build', workflowId: 'wf 1' })).toBe('/build/wf%201');
    expect(hrefFor({ name: 'runs' })).toBe('/runs');
    expect(hrefFor({ name: 'run', runId: 'r1', lens: 'board', stepId: null })).toBe('/runs/r1');
    expect(hrefFor({ name: 'run', runId: 'r1', lens: 'raids', stepId: 'n2' })).toBe('/runs/r1?lens=raids&step=n2');
    expect(hrefFor({ name: 'lab' })).toBe('/lab');
    expect(hrefFor({ name: 'alerts' })).toBe('/alerts');
  });
});
