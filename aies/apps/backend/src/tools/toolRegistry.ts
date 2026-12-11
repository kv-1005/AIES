import type { ToolMetadataPublic } from '@aies/shared-types';
import type { FunctionDeclaration } from '@google/genai';
import type { RegisteredTool } from './types.js';

/**
 * Centralized dependency-injected registry for all permitted AI tools.
 * Arbitrary tools can never be registered from HTTP/frontend requests.
 */
export class ToolRegistry {
  private readonly byId = new Map<string, RegisteredTool<unknown, unknown>>();
  private readonly byName = new Map<string, RegisteredTool<unknown, unknown>>();

  public register<TInput, TOutput>(tool: RegisteredTool<TInput, TOutput>): void {
    if (this.byId.has(tool.toolId)) {
      throw new Error(`Duplicate toolId registration attempted: ${tool.toolId}`);
    }
    if (this.byName.has(tool.name)) {
      throw new Error(`Duplicate tool name registration attempted: ${tool.name}`);
    }
    const cast = tool as RegisteredTool<unknown, unknown>;
    this.byId.set(tool.toolId, cast);
    this.byName.set(tool.name, cast);
  }

  public get(toolId: string): RegisteredTool<unknown, unknown> | undefined {
    return this.byId.get(toolId);
  }

  public getByName(name: string): RegisteredTool<unknown, unknown> | undefined {
    return this.byName.get(name);
  }

  public resolve(toolIdOrName: string): RegisteredTool<unknown, unknown> | undefined {
    return this.byId.get(toolIdOrName) ?? this.byName.get(toolIdOrName);
  }

  public listAll(): RegisteredTool<unknown, unknown>[] {
    return Array.from(this.byId.values());
  }

  public listPublicMetadata(): ToolMetadataPublic[] {
    return this.listAll().map((tool) => ({
      toolId: tool.toolId,
      name: tool.name,
      description: tool.description,
      provider: tool.provider,
      permissionLevel: tool.permissionLevel,
      riskLevel: tool.riskLevel,
      idempotent: tool.idempotent,
      timeoutMs: tool.timeoutMs,
      cachePolicy: { ...tool.cachePolicy },
      rateLimit: { ...tool.rateLimit },
      parametersSchema: tool.parametersJsonSchema,
    }));
  }

  public getPublicMetadata(toolId: string): ToolMetadataPublic | null {
    const tool = this.byId.get(toolId);
    if (!tool) return null;
    return {
      toolId: tool.toolId,
      name: tool.name,
      description: tool.description,
      provider: tool.provider,
      permissionLevel: tool.permissionLevel,
      riskLevel: tool.riskLevel,
      idempotent: tool.idempotent,
      timeoutMs: tool.timeoutMs,
      cachePolicy: { ...tool.cachePolicy },
      rateLimit: { ...tool.rateLimit },
      parametersSchema: tool.parametersJsonSchema,
    };
  }

  /**
   * Converts registered tools into official @google/genai FunctionDeclaration objects.
   */
  public toGeminiFunctionDeclarations(filter?: {
    allowedToolIds?: string[];
    userRole?: 'admin' | 'user';
  }): FunctionDeclaration[] {
    return this.listAll()
      .filter((tool) => {
        if (filter?.allowedToolIds && !filter.allowedToolIds.includes(tool.toolId)) {
          return false;
        }
        if (filter?.userRole === 'user' && tool.permissionLevel === 'ADMIN_ONLY') {
          return false;
        }
        return true;
      })
      .map((tool) => ({
        name: tool.name,
        description: tool.description,
        parametersJsonSchema: tool.parametersJsonSchema,
      }));
  }
}
