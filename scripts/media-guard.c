// The desktop owns stdin. If it disappears (including SIGKILL), reap our one media child.
// Run in a private process group so the desktop can clean up if this guard itself dies.
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/wait.h>
#include <unistd.h>

int main(int argc, char **argv) {
    if (argc < 2) return 125;
    pid_t pid = fork();
    if (pid < 0) return 125;
    if (pid == 0) {
        close(STDIN_FILENO);
        if (open("/dev/null", O_RDONLY) != STDIN_FILENO) _exit(125);
        execv(argv[1], argv + 1);
        _exit(126);
    }
    // Only the worker writes media, progress and diagnostics.
    close(1);
    close(2);
    close(3);
    close(4);
    struct pollfd owner = {STDIN_FILENO, POLLIN, 0};
    int status = 0;
    for (;;) {
        pid_t done = waitpid(pid, &status, WNOHANG);
        if (done == pid) break;
        if (done < 0 && errno != EINTR) return 125;
        int result = poll(&owner, 1, 100);
        if (result == 0 || (result < 0 && errno == EINTR)) continue;
        kill(pid, SIGTERM);
        for (int i = 0; i < 20; ++i) {
            if (waitpid(pid, &status, WNOHANG) == pid) return 130;
            usleep(50000);
        }
        kill(pid, SIGKILL);
        while (waitpid(pid, &status, 0) < 0 && errno == EINTR) {}
        return 130;
    }
    return WIFEXITED(status) ? WEXITSTATUS(status) : 128 + WTERMSIG(status);
}
