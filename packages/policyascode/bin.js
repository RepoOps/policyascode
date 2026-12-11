#!/usr/bin/env node
// The unscoped "policyascode" package only runs @policyascode/cli.
import { run } from '@policyascode/cli/cli';

await run();
