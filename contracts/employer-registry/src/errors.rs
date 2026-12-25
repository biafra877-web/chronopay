use soroban_sdk::contracterror;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum EmployerError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    EmployerNotFound = 3,
    Unauthorized = 4,
    AlreadyRegistered = 5,
    KybNotVerified = 6,
}
