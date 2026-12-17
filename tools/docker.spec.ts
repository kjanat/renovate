import { execa } from 'execa';

describe('tools/docker', () => {
  it('passes every value after --args to docker buildx bake', async () => {
    const { exitCode, stdout } = await execa(
      process.execPath,
      ['tools/docker.ts', 'build', '--args', '--load', 'slim'],
      { env: { PATH: '' }, extendEnv: false, reject: false },
    );

    expect(stdout).toContain('Using args: --load slim');
    expect(exitCode).toBe(1);
  });
});
