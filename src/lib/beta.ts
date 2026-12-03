export const isBeta = (version: string) => /^v?0\./.test(version.trim()) || /-beta/i.test(version);
