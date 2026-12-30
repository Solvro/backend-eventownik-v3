/**
 * The package is ESM-only and TypeScript cannot resolve its types with
 * `module: commonjs`. At runtime Node 22 loads it with a plain `require`.
 */
declare module "file-type" {
  export function fileTypeFromBuffer(
    buffer: Uint8Array,
  ): Promise<{ ext: string; mime: string } | undefined>;
}
