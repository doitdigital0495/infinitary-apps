Adds the `bank` integration kind, the optional `bank` row view on `IntegrationView`, and the `inf:integrations:bank:prepare`, `inf:integrations:bank:app`, `inf:integrations:bank:aspsps`, `inf:integrations:bank:link-start`, `inf:integrations:bank:link-finish`, and `inf:integrations:bank:link-cancel` requests for linking read-only bank accounts through Enable Banking.

An older desktop view that does not list `bank-integration` receives `inf:integrations:list` and `inf:integrations` without `bank` rows or addable entries, so it keeps decoding its closed integration kind list cleanly.
