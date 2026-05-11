// sherpa-onnx-node ships no TypeScript types. The adapter in sherpa-engine.ts
// narrows the import to a local `OfflineTtsLike` structural interface at the
// point of use, so the module is intentionally typed as `any` here. Adding
// fabricated types here would duplicate the adapter's narrowing and rot when
// the native package changes shape between versions.
declare module 'sherpa-onnx-node';
