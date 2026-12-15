/** Whether the file's name ends in one of these: endsIn("md", "mdx"). */
export function endsIn(...endings) {
    return (file) => endings.includes(file.path.slice(file.path.lastIndexOf(".") + 1).toLowerCase());
}
