// Preview bundle only. Never activate a live key or impersonate another country.
export async function verifyPreviewAccount(stripe, env, check) {
  const project=env('LB_STAGE_URL');
  check(/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(project) &&
    project===env('SUPABASE_URL') && /^sk_test_[A-Za-z0-9]+$/.test(env('LB_HOSTED_STRIPE_TEST_KEY')),503);
  const pinned=env('LB_STAGE_SANDBOX_ACCOUNT');
  check(/^acct_[a-zA-Z0-9]+$/.test(pinned),503);
  const account=await stripe.accounts.retrieve();
  check(account.object==='account' && account.id===pinned && /^[A-Z]{2}$/.test(account.country),503);
  const spec=await stripe.countrySpecs.retrieve(account.country);
  check(spec.id===account.country && Array.isArray(spec.supported_payment_currencies) &&
    spec.supported_payment_currencies.includes('php'),503);
}
