/**
 *
 *	@Project: @cldmv/lib-unifi
 *	@Filename: tests/helpers/tls-rsa-vector.mjs
 *	@Date: 2026-12-09T21:00:00-08:00 (1796878800)
 *	@Author: Shinrai <CLDMV>
 *	@Email: <git+npm@cldmv.net>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-09T21:00:00-08:00 (1796878800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview A TEST-ONLY RSA-2048 vector for the SPKI pin (CLDMV/lib-unifi#29). The key pair was generated once for
 * these tests and protects nothing; the certificate is self-signed for `rsa-vector.example` and valid for 100 years.
 * `PIN` is the value the openssl pipeline prints for the certificate, written here as a constant so no test compares
 * the library with a copy of itself:
 *
 *   openssl x509 -in cert.pem -pubkey -noout | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64
 *
 * The private key is stored as base64 PKCS#1 RSAPrivateKey DER (not PEM), to be read with `createPrivateKey({ key, format: "der", type: "pkcs1" })`.
 */

export const RSA_CERT_PEM = `-----BEGIN CERTIFICATE-----
MIIDQjCCAiqgAwIBAgIUHs2+HDNQPCCBRWlCxIKtuUpYusowDQYJKoZIhvcNAQEL
BQAwHTEbMBkGA1UEAwwScnNhLXZlY3Rvci5leGFtcGxlMCAXDTI2MTIxMDA1NDQz
OFoYDzIxMjYxMTE2MDU0NDM4WjAdMRswGQYDVQQDDBJyc2EtdmVjdG9yLmV4YW1w
bGUwggEiMA0GCSqGSIb3DQEBAQUAA4IBDwAwggEKAoIBAQCoQXKyEAHXUe76uoIX
FiQ8DIvKDV4zmbb/016SsJNeWJA+1mi1iQXw2qqNSRGQxb6492OHAw4y1ytspVjF
QwEuJA6c8U/JdZ4Hgh1NRkqjvFK67iVb/XhVGK0moCgaqUTOZ4bzpQvksP/ODRvE
oERhXfB2u5LFuqOWlcuPTLUxKQkOnpgoTVR70cBpYqaYyvH8nxgUEFSGSwBVQduq
wTdXax0/HSgeQkH/wcnuUuUhy+rG676f5GKbdMpU1SMrmXvVZubvAE4MgZdxd5Jw
I44hFwf4vAUSICaxe/VTHcIOhYpJzx6pyNvKG4Zm7XuMLkK7P4CjZM13JmRsys41
MOaNAgMBAAGjeDB2MB0GA1UdDgQWBBTvsdg6WwztY1swcmyehAyCszrqdDAfBgNV
HSMEGDAWgBTvsdg6WwztY1swcmyehAyCszrqdDAPBgNVHRMBAf8EBTADAQH/MCMG
A1UdEQQcMBqCEnJzYS12ZWN0b3IuZXhhbXBsZYcEfwAAATANBgkqhkiG9w0BAQsF
AAOCAQEAC+nGrRe2ulN230IgMAviDjUPhnKO1db2wm1sUg5FSzDiDWnjgeDyz9WN
JbvQEKOjyqT/u6NSXPYvjAndr+Poo0DnU6GJDjH3UY2+PQ12YfYWvFWGHGura4XR
RDeSWmoZF54NhOUNZasydA4W+drGtYAmK21rV4vQ74kAY5NevVhPKVNYgIHWLZsR
foEnq3qPRXwW/UDRYPyfgzTr9GLS+r+zc5Fph7npWmLPDl/iyPC+a7q6mt05UGaO
i8vEerkk4wgOPYPF15e6SeYsmemrR/uPaIdXm9HkaJ2z4q7DKF6A+okP5/yFTjnX
ikmoojNYS/f0HA/H4BzDfNyVWYGBqQ==
-----END CERTIFICATE-----
`;

/** The SubjectPublicKeyInfo DER of the certificate's key, base64. */
export const RSA_SPKI_DER_BASE64 =
	"MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAqEFyshAB11Hu+rqCFxYkPAyLyg1eM5m2/9NekrCTXliQPtZotYkF8NqqjUkRkMW+uPdjhwMOMtcrbKVYxUMBLiQOnPFPyXWeB4IdTUZKo7xSuu4lW/14VRitJqAoGqlEzmeG86UL5LD/zg0bxKBEYV3wdruSxbqjlpXLj0y1MSkJDp6YKE1Ue9HAaWKmmMrx/J8YFBBUhksAVUHbqsE3V2sdPx0oHkJB/8HJ7lLlIcvqxuu+n+Rim3TKVNUjK5l71Wbm7wBODIGXcXeScCOOIRcH+LwFEiAmsXv1Ux3CDoWKSc8eqcjbyhuGZu17jC5Cuz+Ao2TNdyZkbMrONTDmjQIDAQAB";

/** The throwaway private key, PKCS#1 DER, base64. */
export const RSA_KEY_DER_BASE64 =
	"MIIEpQIBAAKCAQEAqEFyshAB11Hu+rqCFxYkPAyLyg1eM5m2/9NekrCTXliQPtZotYkF8NqqjUkRkMW+uPdjhwMOMtcrbKVYxUMBLiQOnPFPyXWeB4IdTUZKo7xSuu4lW/14VRitJqAoGqlEzmeG86UL5LD/zg0bxKBEYV3wdruSxbqjlpXLj0y1MSkJDp6YKE1Ue9HAaWKmmMrx/J8YFBBUhksAVUHbqsE3V2sdPx0oHkJB/8HJ7lLlIcvqxuu+n+Rim3TKVNUjK5l71Wbm7wBODIGXcXeScCOOIRcH+LwFEiAmsXv1Ux3CDoWKSc8eqcjbyhuGZu17jC5Cuz+Ao2TNdyZkbMrONTDmjQIDAQABAoIBAARAYx2Muf8u2tMLE25x6Mh7qKyaWd8D61Pbi3A5df/UTRDJaivsInJLlDOtvPvjg0Y5OhKXSSyPs1EzfGK/pq/7yUK99j4o8q1N5F+nfwtUHuMKUXdZmEjOLtHjCiBiVpLAmvBdI0fMESqruh/lzNSJAyJ86uCELs4HSvV8ArgTPuGhC2xYbeQvT42zKfsCxmSXj/1iyyfHEA7p8KSDFpjVSKshK+Cdia7bqjdpqptR+9/xHYbjgwXSyfo5AFiGlRcXJMWMy77poplJN2giPUckJKWTxXNWYHqiLDrP7806AAtX9EaUNGg1DmVGGkfuR701M3BwoGum+ILxkbhQNQECgYEA1CUHHy4Z5IdEOcoPcB6RUPUF3ziqwunvyGpxT2BdmccQw9YPgHfPTshuqtVC2psrqoTl6DeFgkcf09EjOsIHPCceE+HGRMdl3JjdosjyM3jkc5ptVwrYpMfCuPcSbGb6u5IaM6+hORZnEwCLFN/RiElEVzpGulZCxy9CVk8Rm3UCgYEAywnB+f/J+IRxvX/8sTHCr/fWWXu9Srh1Nv5LDSXymALEeYBEOU5saULdd6plD/BGGGKkh0HfMvugbvAQvOQr+E+jvonkgKhzTZBINLNOMt5kswUzAQawCcuh6fc57PjjCUD7eDB++xA7d/yRdw3515ZRobyV5y6WS1I8Tsvac7kCgYEAvsH033Ki0b1X+ebZbuXtoTBR8WCRG+cjN8GO1eM/BzHav13SXqBdBuhvqqlNDikNYK1T1jVmlbjCw8KAvSsPOmWqRBJ2KA5sZ6oFUYUDVIlWUyT/QI9+Mt11GMECDfujZdqAOQ2qGR0t3gZVCZYgYT4Qd6btRkyei2DRc65xlKkCgYEAsBaIWs9SVOxY0KadevfTB1YEWpsMci9DySwF3yNYICnWSCHMCX9QWoIZHN10xLv3rtJuKrggYVEFtPETMx8YW0SGmIty13pAdbZ6SOpxGYDzCKersmogZn5qsEUvwauhC7eF4Jj+p7NOQCOV7RD769N8fK7XuyYWRsDNePEnRlECgYEAoP9JE2RORe79gMLOF4Jbqn9w/ogFwUa2CilWKj9B9rjhprlP2/iHZUj5K4tAQwP0+De2xVr4PngqyhFh96hGqK1Vs+CKwZsOYotgus2kGwoJuXDzoRNJ/aHhzjn2LYSggAtNNgcfHk6uhmOZzuFHTEYn/nIBitlPzPW9EPd6NbM=";

/** The openssl-computed pin. */
export const RSA_PIN = "sha256/V5Cit8guUcbjQ9PM8MQLGqH1CpeiNKd2wK3l0SinHHU=";
