#if DEBUG
extension DemoChatFixtures {
    static let jsonQuestion = "把三班车整理成 JSON，再给我一行查询命令"
    static let jsonAnswer = """
    整理好了：

    ```json
    {"city":"大阪","trains":[{"leave":"7:00","arrive":"9:33","seat":true},{"leave":"9:30","arrive":"12:03","seat":true},{"leave":"11:00","arrive":"13:33","seat":false}]}
    ```

    查询命令：

    ```
    trains --to osaka
    ```
    """

    public static func json() -> DemoChatState {
        var state = phraseTable()
        state.texts["text:m1"] = jsonQuestion
        state.texts["text:m2"] = jsonAnswer
        return state
    }
}
#endif
