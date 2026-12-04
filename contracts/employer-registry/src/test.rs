#![cfg(test)]

use super::*;
use soroban_sdk::{testutils::Address as _, Address, Env, String};

fn setup(env: &Env) -> (EmployerRegistryContractClient<'_>, Address) {
    let id = env.register(EmployerRegistryContract, ());
    let client = EmployerRegistryContractClient::new(env, &id);
    let admin = Address::generate(env);
    client.initialize(&admin);
    (client, admin)
}

#[test]
fn test_register_and_update_employer() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, _admin) = setup(&env);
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
fn test_double_init_and_status_auth() {
    let env = Env::default();
    env.mock_all_auths();

    let (client, admin) = setup(&env);
    assert!(client.try_initialize(&admin).is_err());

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
