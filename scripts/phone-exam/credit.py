from decimal import Decimal


def most_it_can_cost(rates: dict, kind: str, cpus: int, memory_gib: int, seconds: int) -> Decimal:
    hourly = (
        Decimal(rates[f"gpu_hour_cost_{kind.lower()}"])
        + Decimal(rates["cpu_hour_cost"]) * cpus
        + Decimal(rates["mem_gib_hour_cost"]) * memory_gib
    )
    return hourly * seconds / 3600


def refusal(used: Decimal, planned: Decimal, billed: Decimal, cap: Decimal) -> str | None:
    if billed > 0:
        return f"本月账单已经要自付 {billed:.2f} 美元，不开显卡"
    if used + planned > cap:
        return f"本月已用 {used:.2f} 美元，这次最多再用 {planned:.2f}，会超过 {cap} 美元，不开显卡"
    return None
