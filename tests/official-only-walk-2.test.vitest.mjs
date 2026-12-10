/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/official-only-walk-2.test.vitest.mjs
 *	@Date: 2026-12-10T00:00:00-08:00 (1796889600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T00:00:00-08:00 (1796889600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The official-only operations on the shared walk, second half (lib-unifi#33 stage 11, the last stage). The cases and the checks
 * are in `tests/helpers/official-only-cases.mjs`. Each operation has a single official row, so the walk adds no second route: what goes on
 * the wire is what the hand-written dispatch sent (method, path, body), a refusal of the only row surfaces as the controller's own ApiError
 * with one attempt (the walk rethrows a lone row's error, never `CAPABILITY_UNAVAILABLE`), an instance with no official surface is refused
 * with the leaf's own message before anything is sent, a write's dry run sends nothing and names the row, and the capabilities report counts
 * the operation as walked. The cases are split over two files so each test process stays small.
 */

import { CASES, defineOfficialOnlyTests } from "./helpers/official-only-cases.mjs";

defineOfficialOnlyTests(CASES.slice(30));
