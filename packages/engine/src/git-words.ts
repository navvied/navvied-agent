export const GIT_WORDS = {
  tooManyRepositories: (repositories: number, folders: number, seconds: number): string => `nested repository search stopped at ${repositories} repositories, ${folders} folders or ${seconds} s; deeper repositories share the project checkpoint`,
};
