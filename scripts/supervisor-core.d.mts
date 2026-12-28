export type SupervisorMode = 'development' | 'production';
export type ServiceSpec = { name: 'API' | 'WORKER' | 'INDEXER'; command: string; args: string[]; required: boolean; readiness: 'http' | 'process' };
export declare const SERVICE_NAMES: readonly ['API', 'WORKER', 'INDEXER'];
export declare function parseSupervisorMode(argv?: string[]): SupervisorMode;
export declare function serviceSpecs(options?: { mode?: SupervisorMode; nodePath?: string; nextPath?: string; tsxPath?: string; port?: number }): ServiceSpec[];
export declare function missingProductionArtifacts(specs: ServiceSpec[], root?: string): string[];
export declare function prefixLines(name: string, chunk: unknown, state?: { remainder: string }): string[];
