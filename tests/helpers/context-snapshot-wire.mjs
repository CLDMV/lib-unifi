/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/helpers/context-snapshot-wire.mjs
 *	@Date: 2026-12-10T19:56:41-08:00 (1796961401)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-10T19:58:36-08:00 (1796961516)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The wire a normal caller sees: for each lane (legacy only, official only, both) and each leaf, the requests one fresh instance sends,
 * as `METHOD path?query` with a count. Characterized on dev before #45; the compose-time snapshot must leave every entry unchanged.
 * Hand-written documentation values only.
 */

export const WIRE = {
	"legacy": {
		"networks.list": {
			"ok": true,
			"wire": {
				"GET /proxy/network/api": 1,
				"GET /proxy/network/api/s/default/rest/networkconf": 2,
				"GET /proxy/network/api/s/default/stat/sta": 1,
				"GET /proxy/network/api/s/default/stat/sysinfo": 1,
				"GET /proxy/network/v2/api/site/default/static-dns": 1,
				"POST /api/auth/login": 1
			}
		},
		"networks.update": {
			"ok": true,
			"wire": {
				"PUT /proxy/network/api/s/default/rest/networkconf/11111111222243338444555555555555": 1
			}
		},
		"clients.list": {
			"ok": true,
			"wire": {
				"GET /proxy/network/api/s/default/stat/sta": 1
			}
		},
		"devices.list": {
			"ok": true,
			"wire": {
				"GET /proxy/network/api/s/default/stat/device": 1
			}
		},
		"dns.records.list": {
			"ok": true,
			"wire": {
				"GET /proxy/network/v2/api/site/default/static-dns": 1
			}
		},
		"radius.users.list": {
			"ok": true,
			"wire": {
				"GET /proxy/network/v2/api/site/default/radius/users": 1
			}
		},
		"topology.build": {
			"ok": true,
			"wire": {
				"GET /proxy/network/api/s/default/rest/networkconf": 1,
				"GET /proxy/network/api/s/default/stat/device": 1,
				"GET /proxy/network/api/s/default/stat/sta": 1
			}
		}
	},
	"official": {
		"networks.list": {
			"ok": true,
			"wire": {
				"GET /proxy/network/integration/v1/info": 1,
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/clients?offset=0&limit=1": 1,
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/devices?offset=0&limit=1": 1,
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/dns/policies?offset=0&limit=1": 1,
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/networks/11111111-2222-4333-8444-555555555555": 1,
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/networks/66666666-7777-4888-8999-000000000000": 1,
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/networks?offset=0&limit=1": 1,
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/networks?offset=0&limit=200": 1,
				"GET /proxy/network/integration/v1/sites?offset=0&limit=200": 5
			}
		},
		"networks.update": {
			"ok": true,
			"wire": {
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/networks/11111111-2222-4333-8444-555555555555": 1,
				"PUT /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/networks/11111111-2222-4333-8444-555555555555": 1
			}
		},
		"clients.list": {
			"ok": true,
			"wire": {
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/clients/c1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c": 1,
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/clients/c2b3c4d5-e6f7-4a8b-9c0d-1e2f3a4b5c6d": 1,
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/clients?offset=0&limit=200": 1,
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/networks/11111111-2222-4333-8444-555555555555": 1,
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/networks/66666666-7777-4888-8999-000000000000": 1,
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/networks?offset=0&limit=200": 1
			}
		},
		"devices.list": {
			"ok": true,
			"wire": {
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/devices?offset=0&limit=200": 1
			}
		},
		"dns.records.list": {
			"ok": true,
			"wire": {
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/dns/policies?offset=0&limit=200": 1
			}
		},
		"radius.users.list": {
			"ok": false,
			"code": "CAPABILITY_UNAVAILABLE",
			"wire": {}
		},
		"topology.build": {
			"ok": true,
			"wire": {
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/clients?offset=0&limit=200": 1,
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/devices/b1a2b3c4-d5e6-4f7a-8b9c-1a2b3c4d5e6f": 1,
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/devices/c2b3c4d5-e6f7-4a8b-9c0d-2b3c4d5e6f7a": 1,
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/devices/d3c4d5e6-f7a8-4b9c-0d1e-3c4d5e6f7a8b": 1,
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/devices?offset=0&limit=200": 1,
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/networks/11111111-2222-4333-8444-555555555555": 1,
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/networks/66666666-7777-4888-8999-000000000000": 1,
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/networks?offset=0&limit=200": 1
			}
		}
	},
	"both": {
		"networks.list": {
			"ok": true,
			"wire": {
				"GET /proxy/network/api": 1,
				"GET /proxy/network/api/s/default/rest/networkconf": 1,
				"GET /proxy/network/api/s/default/stat/sta": 1,
				"GET /proxy/network/api/s/default/stat/sysinfo": 1,
				"GET /proxy/network/integration/v1/info": 1,
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/clients?offset=0&limit=1": 1,
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/devices?offset=0&limit=1": 1,
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/dns/policies?offset=0&limit=1": 1,
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/networks/11111111-2222-4333-8444-555555555555": 1,
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/networks/66666666-7777-4888-8999-000000000000": 1,
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/networks?offset=0&limit=1": 1,
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/networks?offset=0&limit=200": 1,
				"GET /proxy/network/integration/v1/sites?offset=0&limit=200": 5,
				"GET /proxy/network/v2/api/site/default/static-dns": 1,
				"POST /api/auth/login": 1
			}
		},
		"networks.update": {
			"ok": true,
			"wire": {
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/networks/11111111-2222-4333-8444-555555555555": 1,
				"PUT /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/networks/11111111-2222-4333-8444-555555555555": 1
			}
		},
		"clients.list": {
			"ok": true,
			"wire": {
				"GET /proxy/network/api/s/default/rest/user": 1,
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/clients/c1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c": 1,
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/clients/c2b3c4d5-e6f7-4a8b-9c0d-1e2f3a4b5c6d": 1,
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/clients?offset=0&limit=200": 1,
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/networks/11111111-2222-4333-8444-555555555555": 1,
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/networks/66666666-7777-4888-8999-000000000000": 1,
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/networks?offset=0&limit=200": 1
			}
		},
		"devices.list": {
			"ok": true,
			"wire": {
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/devices?offset=0&limit=200": 1
			}
		},
		"dns.records.list": {
			"ok": true,
			"wire": {
				"GET /proxy/network/integration/v1/sites/d1a2b3c4-d5e6-4f7a-8b9c-0d1e2f3a4b5c/dns/policies?offset=0&limit=200": 1
			}
		},
		"radius.users.list": {
			"ok": true,
			"wire": {
				"GET /proxy/network/v2/api/site/default/radius/users": 1
			}
		},
		"topology.build": {
			"ok": true,
			"wire": {
				"GET /proxy/network/api/s/default/rest/networkconf": 1,
				"GET /proxy/network/api/s/default/stat/device": 1,
				"GET /proxy/network/api/s/default/stat/sta": 1
			}
		}
	}
};
