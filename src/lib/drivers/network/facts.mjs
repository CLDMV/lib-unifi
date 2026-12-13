/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: src/lib/drivers/network/facts.mjs
 *	@Date: 2026-12-12T00:00:00-08:00 (1797062400)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-12T19:24:34-08:00 (1797132274)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview What a Network version can do, such as Forward Domain from 9.0, whatever the API answers it on. DESIGN-63 step 1
 * places the file; the facts themselves move here in step 4, out of `probe.mjs` and `ip-lane.mjs`, where the version checks live
 * today. Until then this file holds nothing.
 */
