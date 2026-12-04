export interface ResolvedBackend {
  baseUrl: string;
  model: string;
  apiKey?: string;
}

export interface CredentialProvider {
  resolve(ctx: { roomId: string; memberId: string }): Promise<ResolvedBackend>;
}
