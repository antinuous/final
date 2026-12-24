// Entry point so `node --test tests/abi` (Node 20 directory discovery only picks
// *.test.mjs / test-*.mjs / *-test.mjs) runs the conformance harness in
// conformance.mjs. Running `node tests/abi/conformance.mjs` directly also works.
import './conformance.mjs';
