use soroban_sdk::contracterror;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum PayrollError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    InvalidFeeBps = 3,
    InvalidAmount = 4,
    InvalidSchedule = 5,
    InvalidBps = 6,
    InsufficientSurplus = 7,
    StreamNotFound = 8,
    StreamNotActive = 9,
    PeriodNotEnded = 10,
    ExceedsWithdrawable = 11,
    NothingToWithdraw = 12,
    Unauthorized = 13,
    ContractPaused = 14,
    EmployerNotActive = 15,
    InsufficientTaxWithheld = 16,
    TokenNotAllowed = 17,
    ArithmeticOverflow = 18,
    YieldVaultNotConfigured = 19,
    InsufficientLiquidBalance = 20,
    InsufficientYieldPrincipal = 21,
    YieldVaultInUse = 22,
    BatchTooLarge = 23,
    EmptyBatch = 24,
}
