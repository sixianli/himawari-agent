from decimal import Decimal


def most_it_can_cost(rates: dict, kinds: list[str], seconds: int) -> Decimal:
    hourly = (
        max(Decimal(rates[f"gpu_hour_cost_{kind.lower()}"]) for kind in kinds)
        + Decimal(rates["cpu_hour_cost"]) * 2
        + Decimal(rates["mem_gib_hour_cost"]) * 16
    )
    return hourly * seconds / 3600


def refusal(used: Decimal, planned: Decimal, billed: Decimal, cap: Decimal) -> str | None:
    if billed > 0:
        return f"本月账单已经要自付 {billed:.2f} 美元，不开显卡"
    if used + planned > cap:
        return f"本月已用 {used:.2f} 美元，这次最多再用 {planned:.2f}，会超过 {cap} 美元，不开显卡"
    return None
