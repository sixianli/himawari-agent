import type { PhoneCallScope, PhoneCommitment } from "../ports/phone-call.js";

export type PhoneScopeProblem =
  | "nothing_may_be_agreed"
  | "date_outside"
  | "time_outside"
  | "people_outside"
  | "price_over"
  | "price_not_on_card"
  | "other_terms";

export function phoneScopeProblems(
  scope: PhoneCallScope | null,
  commitment: PhoneCommitment,
): readonly PhoneScopeProblem[] {
  if (!scope) return ["nothing_may_be_agreed"];
  const problems: PhoneScopeProblem[] = [];
  const sameDay = scope.windows.filter(({ date }) => date === commitment.date);
  if (sameDay.length === 0) problems.push("date_outside");
  else if (
    !sameDay.some(
      ({ earliest, latest }) => commitment.time >= earliest && commitment.time <= latest,
    )
  )
    problems.push("time_outside");
  if (commitment.people < scope.fewestPeople || commitment.people > scope.mostPeople)
    problems.push("people_outside");
  if (commitment.yenPerPerson !== null) {
    if (scope.mostYenPerPerson === null) problems.push("price_not_on_card");
    else if (commitment.yenPerPerson > scope.mostYenPerPerson) problems.push("price_over");
  }
  if (commitment.otherTerms !== null) problems.push("other_terms");
  return problems;
}

export function samePhoneCommitment(
  left: PhoneCommitment | null,
  right: PhoneCommitment | null,
): boolean {
  if (!left || !right) return left === right;
  return (
    left.date === right.date &&
    left.time === right.time &&
    left.people === right.people &&
    left.yenPerPerson === right.yenPerPerson &&
    left.otherTerms === right.otherTerms
  );
}
