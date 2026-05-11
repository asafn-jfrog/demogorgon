// Minimal ambient declaration for sherpa-onnx-node. The package ships no
// .d.ts; we only consume the OfflineTts constructor and treat its config as
// unknown. The SherpaTtsEngine adapter narrows shapes at runtime.
declare module 'sherpa-onnx-node';
