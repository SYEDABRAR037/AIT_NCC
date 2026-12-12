# Isolated legacy FaceAPI runtime

This is a separate package for historical FaceAPI metadata and gated local runtime review. It is not part of the primary Express backend or the SFace 1:N attendance workflow.

- Node runtime: 22.
- Dependencies: FaceAPI 1.7.15 and TensorFlow.js Node 4.22.0, intentionally isolated here.
- No model weights are included. See `model-assets.json`.
- Default behavior: disabled, loopback health only, no inference endpoint.
- Do not deploy or enable while model, rights, policy, and privacy gates remain pending.

```sh
npm ci --ignore-scripts
npm test
npm audit
npm run build
```

`npm audit` findings in this package are expected to remain visible until a compatible upstream fix exists. The isolated package must not be copied into the main backend image.
