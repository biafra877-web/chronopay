#![cfg(test)]

use super::*;
use soroban_sdk::{testutils::Address as _, Address, Env, String};

fn setup(env: &Env, require_kyb: bool) -> (EmployerRegistryContractClient<'_>, Address) {
    let id = env.register(EmployerRegistryContract, ());
    let client = EmployerRegistryContractClient::new(env, &id);
    let admin = Address::generate(env);
    client.initialize(&admin, &require_kyb);
    (client, admin)
}

#[test]
fn test_register_and_update_employer() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin) = setup(&env, false);
    let owner = Address::generate(&env);
    let name = String::from_str(&env, "Acme Global Ltd");
    let jur = String::from_str(&env, "US-DE");
    let uri = String::from_str(&env, "https://chronopay.dev/employers/acme.json");

    let id = client.register_employer(&owner, &name, &jur, &uri);
    assert_eq!(id, 1);
    assert_eq!(client.employer_count(), 1);
    assert!(client.is_active(&1));

    let new_name = String::from_str(&env, "Acme Global Inc");
    let new_jur = String::from_str(&env, "UK");
    client.update_employer(&1, &new_name, &new_jur, &uri);

    let emp = client.get_employer(&1);
    assert_eq!(emp.name, new_name);
    assert_eq!(emp.jurisdiction, new_jur);
}

#[test]
fn test_kyb_gated_onboarding_and_verifier_role() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, admin) = setup(&env, true);
    let verifier = Address::generate(&env);
    let owner = Address::generate(&env);
    let stranger = Address::generate(&env);

    client.set_verifier(&verifier);

    let id = client.register_employer(
        &owner,
        &String::from_str(&env, "GlobalCo"),
        &String::from_str(&env, "US-DE"),
        &String::from_str(&env, "https://global.example"),
    );

    // Pending KYB: inactive and owner cannot self-activate
    assert!(!client.is_active(&id));
    assert!(!client.is_owner_active(&owner));
    assert!(client.try_set_employer_status(&owner, &id, &true).is_err());

    // Stranger cannot verify
    let kyb_hash = String::from_str(&env, "sha256:abc123");
    assert!(client
        .try_verify_employer(&stranger, &id, &KybStatus::Verified, &kyb_hash)
        .is_err());

    // Delegated verifier approves KYB -> employer becomes active
    client.verify_employer(&verifier, &id, &KybStatus::Verified, &kyb_hash);
    assert!(client.is_active(&id));
    assert!(client.is_owner_active(&owner));

    // Owner can self-pause and re-activate once verified
    client.set_employer_status(&owner, &id, &false);
    assert!(!client.is_active(&id));
    client.set_employer_status(&owner, &id, &true);
    assert!(client.is_active(&id));

    // Admin suspends KYB -> employer inactive and cannot self-activate
    client.verify_employer(
        &admin,
        &id,
        &KybStatus::Suspended,
        &String::from_str(&env, "sha256:suspended"),
    );
    assert!(!client.is_active(&id));
    assert!(client.try_set_employer_status(&owner, &id, &true).is_err());
}

#[test]
fn test_double_init_and_status_auth() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, admin) = setup(&env, false);
    assert!(client.try_initialize(&admin, &false).is_err());

    let owner = Address::generate(&env);
    let stranger = Address::generate(&env);
    let id = client.register_employer(
        &owner,
        &String::from_str(&env, "Nova Labs"),
        &String::from_str(&env, "SG"),
        &String::from_str(&env, "https://nova.example"),
    );

    assert!(client
        .try_set_employer_status(&stranger, &id, &false)
        .is_err());
    client.set_employer_status(&admin, &id, &false);
    assert!(!client.is_active(&id));
    assert!(!client.is_owner_active(&owner));
    client.set_employer_status(&owner, &id, &true);
    assert!(client.is_active(&id));
    assert!(client.is_owner_active(&owner));

    let fetched = client.get_employer_by_owner(&owner);
    assert_eq!(fetched.id, id);

    // Duplicate owner registration must fail
    assert!(client
        .try_register_employer(
            &owner,
            &String::from_str(&env, "Dup"),
            &String::from_str(&env, "US"),
            &String::from_str(&env, "https://dup.example"),
        )
        .is_err());

    // Unregistered owner is not active
    assert!(!client.is_owner_active(&stranger));
}

#[test]
fn test_two_step_admin_transfer() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin) = setup(&env, true);
    let new_admin = Address::generate(&env);

    // Cannot accept before proposal
    assert!(client.try_accept_admin().is_err());

    client.propose_admin(&new_admin);
    client.accept_admin();

    // New admin can now update KYB requirement
    client.set_require_kyb(&false);
    let owner = Address::generate(&env);
    let id = client.register_employer(
        &owner,
        &String::from_str(&env, "Transferred Co"),
        &String::from_str(&env, "US"),
        &String::from_str(&env, "https://example.com"),
    );
    assert!(client.is_active(&id));
}
